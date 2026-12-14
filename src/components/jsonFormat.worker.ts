import { checkJson } from "./jsonFormat";

self.onmessage = (event: MessageEvent<{ input: string; indent: string }>) => {
  const { input, indent } = event.data;
  self.postMessage(checkJson(input, indent));
};
