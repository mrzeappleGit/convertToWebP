use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;

#[derive(Default)]
struct Cancellation {
    flag: Arc<AtomicBool>,
    wake: Notify,
}

fn jobs() -> &'static Mutex<HashMap<String, Arc<Cancellation>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<Cancellation>>>> = OnceLock::new();
    JOBS.get_or_init(Default::default)
}

/// Register before spawning work. Keep this guard in the worker until cleanup finishes.
pub(crate) struct Job {
    id: String,
    emit: Option<Box<dyn Fn(f64) + Send + Sync>>,
    cancel: Arc<Cancellation>,
}

impl Job {
    pub fn start(app: &AppHandle, id: String) -> Result<Self, String> {
        let event = format!("creative-progress-{id}");
        let app = app.clone();
        let task = Self::register(
            Some(Box::new(move |value| {
                let _ = app.emit(&event, value);
            })),
            id,
        )?;
        task.progress(0.);
        Ok(task)
    }

    #[cfg(test)]
    pub fn test(id: &str) -> Self {
        Self::register(None, id.into()).unwrap()
    }

    fn register(emit: Option<Box<dyn Fn(f64) + Send + Sync>>, id: String) -> Result<Self, String> {
        if id.is_empty()
            || id.len() > 100
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("Invalid job ID".into());
        }
        let mut active = jobs().lock().unwrap();
        if active.contains_key(&id) {
            return Err("Job already running".into());
        }
        let cancel = Arc::new(Cancellation::default());
        active.insert(id.clone(), cancel.clone());
        Ok(Self { id, emit, cancel })
    }

    pub fn token(&self) -> Arc<AtomicBool> {
        self.cancel.flag.clone()
    }

    pub fn cancelled(&self) -> bool {
        self.cancel.flag.load(Ordering::Acquire)
    }

    pub fn check(&self) -> Result<(), String> {
        if self.cancelled() {
            Err("Canceled".into())
        } else {
            Ok(())
        }
    }

    pub async fn wait_cancelled(&self) {
        if !self.cancelled() {
            self.cancel.wake.notified().await;
        }
    }

    pub fn progress(&self, fraction: f64) {
        if let Some(emit) = &self.emit {
            emit(fraction.clamp(0., 1.));
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        jobs().lock().unwrap().remove(&self.id);
    }
}

#[tauri::command]
pub(crate) fn cancel_job(job: String) -> Result<(), String> {
    if let Some(cancel) = jobs().lock().unwrap().get(&job) {
        cancel.flag.store(true, Ordering::Release);
        cancel.wake.notify_one();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_progress_scoped_to_a_single_job() {
        let (tx, rx) = std::sync::mpsc::channel();
        let a = Job::register(
            Some(Box::new(move |value| tx.send(value).unwrap())),
            "progress".into(),
        )
        .unwrap();
        let b = Job::test("unrelated");
        b.progress(0.75);
        a.progress(0.5);
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [0.5]);
        let token = a.token();
        cancel_job("progress".into()).unwrap();
        assert!(token.load(Ordering::Acquire));
    }

    #[test]
    fn models_jobs_are_isolated_and_unregister() {
        let a = Job::test("first");
        let b = Job::test("second");
        assert!(Job::register(None, "first".into()).is_err());
        assert!(Job::register(None, "../".into()).is_err());
        cancel_job("first".into()).unwrap();
        assert!(a.check().is_err());
        assert!(b.check().is_ok());
        drop(a);
        assert!(Job::test("first").check().is_ok());
    }
}
