import { decodeText, encodeText } from "./base64Text";

self.onmessage = (event: MessageEvent<{ encode: boolean; value: string }>) => {
  try {
    const { encode, value } = event.data;
    self.postMessage({ text: encode ? encodeText(value) : decodeText(value) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
