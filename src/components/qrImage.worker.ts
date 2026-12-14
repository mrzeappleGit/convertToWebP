import { handleQrRequest, type QrRequest } from "./qrImage";

self.onmessage = ({ data }: MessageEvent<QrRequest>) => {
  try {
    self.postMessage(handleQrRequest(data));
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
