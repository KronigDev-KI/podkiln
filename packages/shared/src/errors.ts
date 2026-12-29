/** Stable codes. The web interface translates them; clients may rely on them. */
export const ERROR_STATUS = {
  invalid_input: 400,
  unknown_placeholder: 400,
  path_not_allowed: 400,
  unauthorized: 401,
  invalid_credentials: 401,
  invalid_setup_code: 401,
  forbidden: 403,
  bad_origin: 403,
  pod_not_allowed: 403,
  not_found: 404,
  pod_not_found: 404,
  app_not_found: 404,
  template_not_found: 404,
  request_not_found: 404,
  already_set_up: 409,
  conflict: 409,
  too_large: 413,
  needs_confirmation: 409,
  pod_running: 409,
  no_free_port: 409,
  folder_not_available: 409,
  insufficient_total_memory: 409,
  rate_limited: 429,
  internal: 500,
  image_pull_failed: 502,
  gpu_not_found: 503,
  memory_busy: 503,
  awaiting_confirmation: 503,
  pod_asleep: 503,
  pod_starting: 503,
  pod_failed: 503,
  start_timeout: 503,
  cancelled: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class PodkilnError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'PodkilnError';
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.details && { details: this.details }) } };
  }
}
