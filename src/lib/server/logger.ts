import type { LogLevel } from './config';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY =
  /address|(^|_)ip$|clientip|token|secret|password|authorization|cookie|body|^location$|^lat$|^lon$/i;

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth > 4) return '[truncated]';
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    const safe: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) continue;
      safe[key] = sanitizeValue(nested, depth + 1);
    }
    return safe;
  }
  return '[unserialisable]';
}

/** Removes address/coordinate/credential-like fields before they reach logs. */
export function redactLogFields(fields: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SENSITIVE_KEY.test(key)) continue;
    safe[key] = sanitizeValue(value, 0);
  }
  return safe;
}

export interface LogSink {
  log(line: string): void;
}

export class Logger {
  constructor(
    private readonly minimumLevel: LogLevel,
    private readonly sink: LogSink = console,
  ) {}

  private write(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[this.minimumLevel]) return;
    const payload = {
      timestamp: new Date().toISOString(),
      level,
      service: 'claim-location',
      message,
      ...redactLogFields(fields),
    };
    try {
      this.sink.log(JSON.stringify(payload));
    } catch {
      // A logging failure must never break the request.
    }
  }

  debug(message: string, fields?: Record<string, unknown>): void {
    this.write('debug', message, fields);
  }

  info(message: string, fields?: Record<string, unknown>): void {
    this.write('info', message, fields);
  }

  warn(message: string, fields?: Record<string, unknown>): void {
    this.write('warn', message, fields);
  }

  error(message: string, fields?: Record<string, unknown>): void {
    this.write('error', message, fields);
  }
}
