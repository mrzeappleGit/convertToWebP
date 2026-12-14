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

type EventSink = Box<dyn Fn(&str, serde_json::Value) + Send + Sync>;

/// Register before spawning work. Keep this guard in the worker until cleanup finishes.
pub(crate) struct Job {
    id: String,
    events: Option<EventSink>,
    emit: Option<Box<dyn Fn(f64) + Send + Sync>>,
    cancel: Arc<Cancellation>,
}

impl Job {
    pub fn start(app: &AppHandle, id: String) -> Result<Self, String> {
        let event = format!("creative-progress-{id}");
        let progress_app = app.clone();
        let mut task = Self::register(
            Some(Box::new(move |value| {
                let _ = progress_app.emit(&event, value);
            })),
            id,
        )?;
        let app = app.clone();
        task.events = Some(Box::new(move |event, payload| {
            let _ = app.emit(event, payload);
        }));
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
        Ok(Self {
            id,
            events: None,
            emit,
            cancel,
        })
    }

    /// Verify every input, including joined clips and logo dependencies.
    pub(crate) fn check_sources(&self) -> Result<(), String> {
        self.check()?;
        if self.id.starts_with("q-") {
            crate::queue::check(&self.id)?;
        }
        Ok(())
    }

    pub(crate) fn publish(
        &self,
        file: tempfile::NamedTempFile,
        target: &std::path::Path,
    ) -> Result<String, String> {
        self.check()?;
        if self.id.starts_with("q-") {
            crate::queue::publish(&self.id, file, target)
        } else {
            crate::exports::publish(file, target)
        }
    }

    pub fn emit(&self, event: &str, value: impl serde::Serialize) {
        if let Some(send) = &self.events {
            send(event, serde_json::json!([self.id, value]));
        }
    }

    /// Drain stdout/stderr on worker threads while polling only this job's child.
    pub fn wait_child(
        &self,
        child: &mut std::process::Child,
    ) -> Result<std::process::ExitStatus, String> {
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status),
                Ok(None) if !self.cancelled() => {
                    std::thread::sleep(std::time::Duration::from_millis(40))
                }
                result => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(result
                        .err()
                        .map(|e| e.to_string())
                        .unwrap_or_else(|| "Canceled".into()));
                }
            }
        }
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
    crate::queue::cancel(&job);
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
