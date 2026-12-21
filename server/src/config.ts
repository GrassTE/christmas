import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DateTime, IANAZone } from 'luxon';

export interface DatabaseConfig {
  host: string;
  port: number;
  name: string;
  user: string;
  password: string;
  ssl: boolean;
  sslRejectUnauthorized: boolean;
  connectionLimit: number;
}

export type TrackingProvider = 'none' | 'kuaidi100_public' | 'kuaidi100';

export interface TrackingConfig {
  provider: TrackingProvider;
  customer: string;
  key: string;
  timeoutMs: number;
  refreshCooldownSeconds: number;
}

export interface AppConfig {
  timezone: string;
  initialDeadlineAt: string | null;
  database: DatabaseConfig;
  tracking: TrackingConfig;
  admin: {
    username: string;
    password: string;
  };
  encryptionKey: string;
}

export interface RuntimeEnv {
  host: string;
  port: number;
  nodeEnv: string;
  staticDir: string;
  cookieSecure: boolean;
  trustProxy: false | true | number | string;
  authRateLimitMax: number;
  adminAuthRateLimitMax: number;
}

const ISO_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function fail(message: string): never {
  throw new Error(`配置错误：${message}`);
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) fail(`${name} 必须是正整数。`);
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${name} 必须是正整数。`);
  return value;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return fallback;
}

export function defaultConfigPath(): string {
  return process.env.APP_CONFIG_PATH?.trim()
    ? path.resolve(process.env.APP_CONFIG_PATH.trim())
    : path.resolve(process.cwd(), 'config/app.json');
}

export function loadConfig(configPath = defaultConfigPath()): AppConfig {
  let raw: string;
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch {
    fail(`无法读取配置文件 ${configPath}。请从 config/app.example.json 复制一份并填写。`);
  }
  // Tolerate a UTF-8 BOM (some Windows editors / PowerShell write one).
  raw = raw.replace(/^\uFEFF/, '');

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(`配置文件 ${configPath} 不是合法的 JSON。`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('配置文件根节点必须是 JSON 对象。');
  }
  const obj = parsed as Record<string, unknown>;

  const timezone = typeof obj.timezone === 'string' ? obj.timezone.trim() : '';
  if (!timezone || !IANAZone.isValidZone(timezone)) {
    fail('timezone 必须是合法的 IANA 时区，例如 Asia/Shanghai。');
  }

  // External MySQL connection: all of this lives in the config file (not env).
  const databaseRaw = obj.database;
  if (!databaseRaw || typeof databaseRaw !== 'object' || Array.isArray(databaseRaw)) {
    fail('database 必须包含外部 MySQL 的连接信息：host、port、name、user、password。');
  }
  const databaseObj = databaseRaw as Record<string, unknown>;
  const dbHost = typeof databaseObj.host === 'string' ? databaseObj.host.trim() : '';
  if (
    !dbHost ||
    dbHost.length > 255 ||
    /[\s\u0000-\u001f\u007f]/.test(dbHost)
  ) {
    fail('database.host 必须是外部 MySQL 服务器的主机名或 IP（不能含空白或控制字符）。');
  }
  if (
    typeof databaseObj.port !== 'number' ||
    !Number.isInteger(databaseObj.port) ||
    databaseObj.port < 1 ||
    databaseObj.port > 65535
  ) {
    fail('database.port 必须是 1–65535 的整数，例如 3306。');
  }
  const dbName = typeof databaseObj.name === 'string' ? databaseObj.name.trim() : '';
  if (!dbName || !/^[A-Za-z0-9_$-]{1,64}$/.test(dbName)) {
    fail('database.name 必须是 1–64 个字符的数据库名（仅字母、数字、_、$、-）。');
  }
  const dbUser = typeof databaseObj.user === 'string' ? databaseObj.user.trim() : '';
  if (!dbUser || dbUser.length > 80 || /[\u0000-\u001f\u007f]/.test(dbUser)) {
    fail('database.user 必须是 1–80 个字符的 MySQL 用户名。');
  }
  if (typeof databaseObj.password !== 'string' || databaseObj.password.length > 512) {
    fail('database.password 必须是字符串（最长 512 字符）。');
  }
  let dbSsl = false;
  if (databaseObj.ssl !== undefined) {
    if (typeof databaseObj.ssl !== 'boolean') fail('database.ssl 必须是 true 或 false。');
    dbSsl = databaseObj.ssl;
  }
  let dbSslRejectUnauthorized = true;
  if (databaseObj.sslRejectUnauthorized !== undefined) {
    if (typeof databaseObj.sslRejectUnauthorized !== 'boolean') {
      fail('database.sslRejectUnauthorized 必须是 true 或 false。');
    }
    dbSslRejectUnauthorized = databaseObj.sslRejectUnauthorized;
  }
  let dbConnectionLimit = 10;
  if (databaseObj.connectionLimit !== undefined) {
    if (
      typeof databaseObj.connectionLimit !== 'number' ||
      !Number.isInteger(databaseObj.connectionLimit) ||
      databaseObj.connectionLimit < 1 ||
      databaseObj.connectionLimit > 50
    ) {
      fail('database.connectionLimit 必须是 1–50 的整数。');
    }
    dbConnectionLimit = databaseObj.connectionLimit;
  }

  const adminRaw = obj.admin;
  if (!adminRaw || typeof adminRaw !== 'object' || Array.isArray(adminRaw)) {
    fail('admin 必须包含 username 和 password。');
  }
  const adminObj = adminRaw as Record<string, unknown>;
  const username = typeof adminObj.username === 'string' ? adminObj.username.trim() : '';
  const password = typeof adminObj.password === 'string' ? adminObj.password : '';
  if (username.length < 2 || username.length > 32 || /[\u0000-\u001f\u007f]/.test(username)) {
    fail('admin.username 必须是 2–32 个字符，且不能含控制字符。');
  }
  if (password.length < 8 || password.length > 128) {
    fail('admin.password 必须是 8–128 个字符。');
  }

  const encryptionKey = typeof obj.encryptionKey === 'string' ? obj.encryptionKey.trim() : '';
  let keyBytes: Buffer | null = null;
  try {
    keyBytes = Buffer.from(encryptionKey, 'base64');
  } catch {
    keyBytes = null;
  }
  if (!keyBytes || keyBytes.length !== 32 || keyBytes.toString('base64') !== encryptionKey) {
    fail('encryptionKey 必须是 Base64 编码的 32 字节随机密钥（可用 openssl rand -base64 32 生成）。');
  }

  let initialDeadlineAt: string | null = null;
  if (obj.initialDeadlineAt !== undefined && obj.initialDeadlineAt !== null && obj.initialDeadlineAt !== '') {
    if (typeof obj.initialDeadlineAt !== 'string' || !ISO_WITH_ZONE.test(obj.initialDeadlineAt.trim())) {
      fail('initialDeadlineAt 必须是带时区的 ISO 8601 时间，或 null。');
    }
    const dt = DateTime.fromISO(obj.initialDeadlineAt.trim(), { setZone: true });
    if (!dt.isValid) fail('initialDeadlineAt 不是合法时间。');
    initialDeadlineAt = dt.toUTC().toISO({ suppressMilliseconds: false });
  }

  // Optional shipment tracking API configuration. Missing block = disabled.
  let tracking: TrackingConfig = {
    provider: 'none',
    customer: '',
    key: '',
    timeoutMs: 8000,
    refreshCooldownSeconds: 20,
  };
  if (obj.tracking !== undefined) {
    if (!obj.tracking || typeof obj.tracking !== 'object' || Array.isArray(obj.tracking)) {
      fail('tracking 必须是包含 provider 等字段的对象。');
    }
    const trackingObj = obj.tracking as Record<string, unknown>;
    const provider = trackingObj.provider ?? 'none';
    if (provider !== 'none' && provider !== 'kuaidi100_public' && provider !== 'kuaidi100') {
      fail('tracking.provider 只能是 none、kuaidi100_public 或 kuaidi100。');
    }
    const customer =
      trackingObj.customer === undefined
        ? ''
        : typeof trackingObj.customer === 'string'
          ? trackingObj.customer.trim()
          : fail('tracking.customer 必须是字符串。');
    const key =
      trackingObj.key === undefined
        ? ''
        : typeof trackingObj.key === 'string'
          ? trackingObj.key.trim()
          : fail('tracking.key 必须是字符串。');
    if (provider === 'kuaidi100' && (!customer || !key)) {
      fail('tracking.provider 为 kuaidi100 时必须填写 tracking.customer 与 tracking.key。');
    }
    let timeoutMs = 8000;
    if (trackingObj.timeoutMs !== undefined) {
      if (
        typeof trackingObj.timeoutMs !== 'number' ||
        !Number.isInteger(trackingObj.timeoutMs) ||
        trackingObj.timeoutMs < 1000 ||
        trackingObj.timeoutMs > 20000
      ) {
        fail('tracking.timeoutMs 必须是 1000–20000 的整数。');
      }
      timeoutMs = trackingObj.timeoutMs;
    }
    let refreshCooldownSeconds = 20;
    if (trackingObj.refreshCooldownSeconds !== undefined) {
      if (
        typeof trackingObj.refreshCooldownSeconds !== 'number' ||
        !Number.isInteger(trackingObj.refreshCooldownSeconds) ||
        trackingObj.refreshCooldownSeconds < 5 ||
        trackingObj.refreshCooldownSeconds > 3600
      ) {
        fail('tracking.refreshCooldownSeconds 必须是 5–3600 的整数。');
      }
      refreshCooldownSeconds = trackingObj.refreshCooldownSeconds;
    }
    tracking = {
      provider: provider as TrackingProvider,
      customer,
      key,
      timeoutMs,
      refreshCooldownSeconds,
    };
  }

  return {
    timezone,
    initialDeadlineAt,
    database: {
      host: dbHost,
      port: databaseObj.port,
      name: dbName,
      user: dbUser,
      password: databaseObj.password,
      ssl: dbSsl,
      sslRejectUnauthorized: dbSslRejectUnauthorized,
      connectionLimit: dbConnectionLimit,
    },
    tracking,
    admin: { username, password },
    encryptionKey,
  };
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): RuntimeEnv {
  const port = parsePositiveInt(source.PORT, 3000, 'PORT');
  const rawTrust = source.TRUST_PROXY?.trim();

  let trustProxy: false | true | number | string = false;
  if (rawTrust && !['false', '0', 'off', 'no'].includes(rawTrust.toLowerCase())) {
    if (rawTrust.toLowerCase() === 'true') trustProxy = true;
    else if (/^\d+$/.test(rawTrust)) trustProxy = Number(rawTrust);
    else trustProxy = rawTrust;
  }

  return {
    host: source.HOST?.trim() || '0.0.0.0',
    port,
    nodeEnv: source.NODE_ENV?.trim() || 'development',
    staticDir: source.STATIC_DIR?.trim()
      ? path.resolve(source.STATIC_DIR.trim())
      : path.resolve(process.cwd(), 'dist/web'),
    cookieSecure: parseBoolean(source.COOKIE_SECURE, false),
    trustProxy,
    authRateLimitMax: parsePositiveInt(source.AUTH_RATE_LIMIT_MAX, 80, 'AUTH_RATE_LIMIT_MAX'),
    adminAuthRateLimitMax: parsePositiveInt(
      source.ADMIN_AUTH_RATE_LIMIT_MAX,
      30,
      'ADMIN_AUTH_RATE_LIMIT_MAX',
    ),
  };
}

/** Load a local .env file when present (Node >= 20.12). Existing variables win. */
export function loadDotEnvIfPresent(filePath = path.resolve(process.cwd(), '.env')): void {
  if (!existsSync(filePath)) return;
  const maybeLoad = (process as unknown as { loadEnvFile?: (p?: string) => void }).loadEnvFile;
  if (typeof maybeLoad === 'function') {
    try {
      maybeLoad.call(process, filePath);
    } catch {
      // A malformed .env should not crash when the environment is already populated.
    }
  }
}
