import { loadSsmParams } from "@internal/utils/load-ssm-params"; // Import directly to avoid circular dependency
import {
  SSM_PARAM__OIDC_ISSUER,
  SSM_PARAM_CORS_ALLOWED_ORIGINS,
  SSM_PARAM_CSP_ALLOWLIST,
  SSM_PARAM_DB_HOST,
  SSM_PARAM_DB_NAME,
  SSM_PARAM_DB_PASS,
  SSM_PARAM_DB_PORT,
  SSM_PARAM_DB_USER,
  SSM_PARAM_DOMAIN_NAME,
  SSM_PARAM_FILES_BUCKET,
  SSM_PARAM_FILES_MAX_SIZE_MB,
  SSM_PARAM_FILES_MODE,
  SSM_PARAM_FILES_PUBLIC_BASE,
  SSM_PARAM_FILES_QUOTA_GB,
  SSM_PARAM_TOKEN_SECRET,
} from "@/constants";
import Joi from "joi";
import { Client } from "openid-client";
import { initOidcConfig } from "./init-oidc-config";

export type ConfigBase = {
  port: number;
  env: string;
  region: string;
  ssmParams: Record<string, string>;
  runningOnLambda: boolean;
  projectName: string;
  homePageUrl: string;
  corsAllowedOrigins: string;
  apiTextBodySizeLimit: string;
  authTokenSecret: string;
  serverTimeZone: number;
  databaseUrl: string;
  cloudWatchLogPath: string;
  httpRequestTimeout: number;

  oidc: {
    issuer: string;
    clientId: string;
    clientSecret: string;
    scopes: string;
    loginCallbackUrl: string;
    authTimeTolerance: number;
    client: Client;
  };

  swagger: {
    title: string;
    path: string;
    explorer: boolean;
    customCss: string;
  };

  logging: {
    logApiRequest: boolean;
    logApiResponse: boolean;
    excludedPaths: string[];
  };

  /**
   * The File service (RFC 0073) — project object storage, consumed through
   * `_internal/features/files`. `mode: 'local'` (no `files-*` SSM params — the Build
   * sandbox condition) stores objects under `localDir` and serves them via dev api
   * routes; `mode: 's3'` uses the provisioned bucket with presigned URLs.
   */
  files: {
    mode: "local" | "s3";
    bucket: string;
    publicBaseUrl: string;
    maxSizeMb: number;
    quotaGb: number;
    /** Comma-separated content-type allowlist; `*` wildcard, `!type` negates (blocklist). */
    allowedContentTypes: string;
    /** Object key prefix identifying this api app within the project (RFC 0058). */
    appKey: string;
    /** Local-transport data dir (relative to cwd or absolute). */
    localDir: string;
  };

  // RFC 0062 §5 — hardening numbers live in config, not inline in middleware code. The CSP
  // allowlist is the seam packs/integrations (0052) push extra script/connect/img sources
  // into; per-route-class rate limits follow the route's auth requirement (see
  // `_internal/app/rate-limit-classes.ts` for how a request resolves to a class).
  security: {
    cspAllowlist: string[];
    rateLimits: {
      auth: { windowMs: number; max: number };
      public: { windowMs: number; max: number };
      authed: { windowMs: number; max: number };
    };
  };
};

type EnvVars = {
  PROJECT_NAME: string;
  AWS_REGION: string;
  NODE_ENV: string;
  PORT?: number;
  API_ROUTE_PREFIX?: string;
  HOME_PAGE_URL?: string;
  DATABASE_URL?: string;
  TOKEN_SECRET?: string;
} & NodeJS.ProcessEnv;

export type BaseConfigContext = {
  config: ConfigBase;
  envVars: EnvVars;
  ssmParams: Record<string, string>;
  prefix: string;
};

const envVarsSchema = Joi.object()
  .keys({
    PROJECT_NAME: Joi.string().required(),
    AWS_REGION: Joi.string().required(),
    NODE_ENV: Joi.string().required(),
    PORT: Joi.number(),
    HOME_PAGE_URL: Joi.string(),
    DATABASE_URL: Joi.string(),
    TOKEN_SECRET: Joi.string(),
    HAS_SSM_PARAMS: Joi.boolean().required(),
  })
  .unknown();

export async function initBaseConfig(): Promise<BaseConfigContext> {
  const { value: envVars, error } = envVarsSchema
    .prefs({ errors: { label: "key" } })
    .validate(process.env);

  if (error) {
    throw new Error(`Config validation error: ${error.message}`);
  }

  const hasSsmParams = envVars.HAS_SSM_PARAMS;
  const env = envVars.NODE_ENV;
  const region = envVars.AWS_REGION;
  const prefix = `/${envVars.PROJECT_NAME}-${env}`;
  const runningOnLambda = !!process.env.AWS_LAMBDA_FUNCTION_NAME; // AWS Lambda function name is set in the Lambda environment.

  const ssmParams = hasSsmParams
    ? await loadSsmParams(region, prefix)
    : ({} as Record<string, string>);

  const config: ConfigBase = {
    port: +envVars.PORT || 3000,
    env,
    region,
    ssmParams,
    runningOnLambda,
    projectName: envVars.PROJECT_NAME,
    // Single public domain for web/api/ws routed by CloudFront (e.g. https://web.sapilon.com).
    // Backward compatible with the legacy SSM param `home-page-url`.
    homePageUrl:
      envVars.HOME_PAGE_URL ||
      ssmParams[SSM_PARAM_DOMAIN_NAME] ||
      ssmParams["home-page-url"],
    corsAllowedOrigins: ssmParams[SSM_PARAM_CORS_ALLOWED_ORIGINS],
    apiTextBodySizeLimit: "1mb",
    authTokenSecret: envVars.TOKEN_SECRET || ssmParams[SSM_PARAM_TOKEN_SECRET],
    serverTimeZone: 0, // GMT+0
    databaseUrl: envVars.DATABASE_URL || "",
    httpRequestTimeout: 10 * 60_000,
    swagger: {
      title: "API Docs",
      path: "/api-docs",
      explorer: true,
      customCss: "",
    },
    logging: {
      logApiRequest: true,
      logApiResponse: true,
      excludedPaths: ["/health"],
    },
    cloudWatchLogPath: `${prefix}-api:app`,

    // RFC 0073 §5.3 — transport resolution: `s3` only when infra has written the
    // files-* params (setup-files); otherwise local (the Build-sandbox condition).
    files: {
      mode:
        ssmParams[SSM_PARAM_FILES_MODE] === "s3" &&
        ssmParams[SSM_PARAM_FILES_BUCKET]
          ? "s3"
          : "local",
      bucket: ssmParams[SSM_PARAM_FILES_BUCKET] || "",
      publicBaseUrl: ssmParams[SSM_PARAM_FILES_PUBLIC_BASE] || "",
      maxSizeMb: Number(ssmParams[SSM_PARAM_FILES_MAX_SIZE_MB]) || 25,
      quotaGb: Number(ssmParams[SSM_PARAM_FILES_QUOTA_GB]) || 10,
      // Permissive-with-blocklist default (RFC 0073 §6): everything except executables.
      allowedContentTypes:
        process.env.FILES_ALLOWED_CONTENT_TYPES ||
        "*,!application/x-msdownload,!application/x-msdos-program,!application/x-sh,!application/x-executable",
      appKey: process.env.FILES_APP_KEY || "api",
      localDir: process.env.FILES_LOCAL_DIR || "data/files",
    },

    security: {
      cspAllowlist: (ssmParams[SSM_PARAM_CSP_ALLOWLIST] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      rateLimits: {
        // RFC 0062 §5 — per-route-class limits: auth routes tight (brute-force surface),
        // public moderate, authed generous (a signed-in user is already accountable).
        auth: { windowMs: 15 * 60_000, max: 20 },
        public: { windowMs: 15 * 60_000, max: 300 },
        authed: { windowMs: 15 * 60_000, max: 1000 },
      },
    },

    oidc: null,
  };

  // TODO: `sslmode=no-verify` encrypts but skips certificate verification — switch to
  // `verify-full` with the RDS CA bundle once it's baked into the deploy artifacts.
  if (!envVars.DATABASE_URL && ssmParams[SSM_PARAM_DB_HOST]) {
    config.databaseUrl = `postgresql://${ssmParams[SSM_PARAM_DB_USER]}:${ssmParams[SSM_PARAM_DB_PASS]}@${
      ssmParams[SSM_PARAM_DB_HOST]
    }:${ssmParams[SSM_PARAM_DB_PORT]}/${ssmParams[SSM_PARAM_DB_NAME]}?sslmode=no-verify`;
  }

  if (ssmParams[SSM_PARAM__OIDC_ISSUER]) {
    config.oidc = await initOidcConfig(ssmParams, config.homePageUrl);
  }

  return {
    config,
    envVars,
    ssmParams,
    prefix,
  };
}
