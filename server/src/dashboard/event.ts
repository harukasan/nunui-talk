// What the nui heard and did in one request, for the dashboard.
export interface NuiEvent {
  // Milliseconds since the epoch.
  at: number;
  // Such as "GET /v1/live".
  route: string;
  deviceId: string | null;
  transcript: string;
  speech?: string;
  code?: string | null;
  // /v1/hear: what the code listened for, and which one was heard.
  choices?: string[];
  choice?: string | null;
  // /v1/fix: the error of the code on the device.
  error?: string;
  timings: Record<string, number>;
}

// An event as the dashboard stores it, with its order.
export type StoredEvent = NuiEvent & { id: number };

// Keeps an event for the dashboard.
export type Recorder = (event: NuiEvent) => Promise<void>;
