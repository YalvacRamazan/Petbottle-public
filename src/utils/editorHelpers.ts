export function stepCyclicIndex(
  current: number,
  length: number,
  delta: 1 | -1
): number {
  if (length <= 0) {
    return 0;
  }
  return (((current + delta) % length) + length) % length;
}

export interface MinimalDataChannel {
  bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  readyState: RTCDataChannelState;
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject
  ) => void;
}

export function waitForBufferDrain(
  channel: MinimalDataChannel,
  highWaterMark = 2 * 1024 * 1024,
  lowWaterMark = 1024 * 1024
): Promise<void> {
  if (channel.readyState !== "open" || channel.bufferedAmount <= highWaterMark) {
    return Promise.resolve();
  }

  channel.bufferedAmountLowThreshold = lowWaterMark;

  return new Promise<void>((resolve) => {
    const done = () => {
      channel.removeEventListener("bufferedamountlow", done);
      channel.removeEventListener("close", done);
      channel.removeEventListener("error", done);
      resolve();
    };
    channel.addEventListener("bufferedamountlow", done);
    channel.addEventListener("close", done);
    channel.addEventListener("error", done);
  });
}
