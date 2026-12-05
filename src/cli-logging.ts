const REDACTED = '[REDACTED]';

type LoggableConfig = Record<string, unknown>;

export function sanitizeMcpServerConfigForLog(config: unknown): LoggableConfig {
  return redactSecretKeys(config as LoggableConfig);
}

function redactSecretKeys(value: unknown): LoggableConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const redacted: LoggableConfig = {};
  for (const [key, nestedValue] of Object.entries(value as LoggableConfig)) {
    if (isSecretKey(key)) {
      redacted[key] = nestedValue ? REDACTED : nestedValue;
    } else {
      redacted[key] = redactNestedValue(nestedValue);
    }
  }

  return redacted;
}

function redactNestedValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactNestedValue);
  }
  return value && typeof value === 'object' ? redactSecretKeys(value) : value;
}

function isSecretKey(key: string): boolean {
  return /(?:api[-_]?key|token|secret|password|credential)/i.test(key);
}
