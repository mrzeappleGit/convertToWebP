import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { runCreative } from "../components/creativeJobs";
import App from "../App";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const { dispose, listen } = vi.hoisted(() => ({ dispose: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
const info = {
  id: "background", name: "U2Net", purpose: "Remove backgrounds", source: "rembg", license: "Apache-2.0",
  url: "https://example.org/weights", file: "u2netp.onnx", bytes: 4574861, installed: false, corrupt: false,
};
const calls = vi.mocked(invoke);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  listen.mockResolvedValue(dispose);
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === "model_status") return args?.id === "background" ? info :
      { ...info, id: "speech", name: "Whisper", installed: true };
    return null;
  });
});

async function show() {
  render(<App />);
  expect(calls).not.toHaveBeenCalledWith("model_status", expect.anything());
  click("Menu");
  click("Optional models");
  await screen.findByText("U2Net");
}

describe("ModelManager · Optional model manager", () => {
  it("ignores late events and aborts after a job settles", async () => {
    const abort = new AbortController();
    const progress = vi.fn();
    calls.mockResolvedValueOnce("saved");
    await expect(runCreative("export", {}, abort.signal, progress)).resolves.toBe("saved");
    listen.mock.calls[0][1]({ payload: 0.76 });
    abort.abort();
    expect(progress).not.toHaveBeenCalled();
    expect(calls).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("aborts while a listener is pending without ever invoking the job", async () => {
    const abort = new AbortController();
    let ready!: () => void;
    listen.mockImplementationOnce(() => new Promise(resolve => { ready = () => resolve(dispose); }));
    const attempt = runCreative("install_model", {}, abort.signal, vi.fn());
    await waitFor(() => expect(listen).toHaveBeenCalledOnce());
    abort.abort();
    ready();
    await expect(attempt).rejects.toMatchObject({ name: "AbortError" });
    expect(dispose).toHaveBeenCalledOnce();
    expect(calls).not.toHaveBeenCalled();
  });

  it("only checks after opening, displays provenance, and supports offline import and removal", async () => {
    await show();
    expect(screen.getAllByText(/Apache-2.0/)[0]).toHaveTextContent(/4.6 MB/);
    expect(screen.getAllByText(/rembg/)[0]).toBeVisible();
    expect(calls).not.toHaveBeenCalledWith("install_model", expect.anything());
    calls.mockResolvedValueOnce(null);
    click("Import file");
    await waitFor(() => expect(screen.getByRole("button", { name: "Download" })).toBeEnabled());
    expect(calls).not.toHaveBeenCalledWith("install_model", expect.anything());
    calls.mockResolvedValueOnce("/offline").mockResolvedValueOnce({ ...info, installed: true });
    click("Import file");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2));
    expect(calls).toHaveBeenCalledWith("install_model", { id: "background", localPath: "/offline", job: expect.any(String) });
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    await screen.findByRole("button", { name: "Download" });
    expect(calls).toHaveBeenCalledWith("remove_model", { id: "background" });
  });

  it("retries failures and cancels only the active job, disposing listeners", async () => {
    await show();
    calls.mockRejectedValueOnce("Digest mismatch");
    click("Download");
    expect(await screen.findByRole("alert")).toHaveTextContent("Digest mismatch");
    expect(dispose).toHaveBeenCalledTimes(1);
    let end!: (reason: string) => void;
    calls.mockImplementationOnce(() => new Promise((_, reject) => { end = reject; }));
    click("Retry");
    await waitFor(() => expect(calls.mock.calls.filter(([name]) => name === "install_model")).toHaveLength(2));
    const installs = calls.mock.calls.filter(([name]) => name === "install_model");
    const job = installs[1][1]?.job;
    expect(job).not.toBe(installs[0][1]?.job);
    expect(listen).toHaveBeenCalledWith("creative-progress-" + job, expect.any(Function));
    act(() => listen.mock.calls[1][1]({ payload: 0.61 }));
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "0.61");
    expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeVisible();
    click("Cancel");
    expect(calls).toHaveBeenCalledWith("cancel_job", { job });
    end("Canceled");
    await waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
    click("Done");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
