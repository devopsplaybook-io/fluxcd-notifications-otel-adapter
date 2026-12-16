import { SeverityNumber } from "@opentelemetry/api-logs";
import type { FluxEventPayload } from "./AppRoutes";

interface CapturedLogRecord {
  body?: unknown;
  attributes?: Record<string, unknown>;
  severityText?: string;
  severityNumber?: number;
  hrTime?: [number, number];
  spanContext?: { traceId?: string; spanId?: string };
}

const exporterOptions: Array<Record<string, unknown>> = [];
const exportedRecords: CapturedLogRecord[] = [];

jest.mock("@opentelemetry/exporter-logs-otlp-http", () => ({
  OTLPLogExporter: class MockOtlpLogExporter {
    constructor(options: Record<string, unknown>) {
      exporterOptions.push(options);
    }
    export(
      records: CapturedLogRecord[],
      cb: (result: { code: number }) => void,
    ): void {
      exportedRecords.push(...records);
      cb({ code: 0 });
    }
    forceFlush(): Promise<void> {
      return Promise.resolve();
    }
    shutdown(): Promise<void> {
      return Promise.resolve();
    }
  },
}));

const mockConfig: Record<string, unknown> = {};
jest.mock("./Config", () => ({ Config: jest.fn(() => mockConfig) }));

// swc hoists static imports above jest.mock, so require after the mocks.
const { start, main } = require("./App");
const { OTelLogger, OTelTracer, OTelMeter } = require("./OTelContext");

const COLLECTOR_URL = "http://collector.test:4318/v1/logs";
const EVENT_TIMESTAMP = new Date(Date.now() - 60_000).toISOString();

function resetConfig(overrides: Record<string, unknown> = {}): void {
  for (const key of Object.keys(mockConfig)) {
    delete mockConfig[key];
  }
  Object.assign(mockConfig, {
    API_PORT: 0,
    SERVICE_ID: "fluxcd-notifications",
    VERSION: "1.2.3",
    WEBHOOK_AUTHORIZATION_HEADER: "",
    WEBHOOK_AUTH_REQUIRED: false,
    WEBHOOK_RATE_LIMIT_PER_MINUTE: 600,
    TRUST_PROXY: "",
    OPENTELEMETRY_CONSOLE_LOG_MODE: "never",
    OPENTELEMETRY_COLLECTOR_HTTP_LOGS: COLLECTOR_URL,
    reload: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  });
}

function fullFluxPayload(): FluxEventPayload {
  return {
    severity: "info",
    timestamp: EVENT_TIMESTAMP,
    message: "Deployment my-app applied successfully",
    reason: "ReconciliationSucceeded",
    involvedObject: {
      apiVersion: "kustomize.toolkit.fluxcd.io/v1",
      kind: "Kustomization",
      name: "apps",
      namespace: "flux-system",
      uid: "3f9a2b1c-0000-0000-0000-000000000001",
    },
    reportingController: "kustomize-controller",
    metadata: {
      cluster: "production-us-east-1",
      "kustomize.toolkit.fluxcd.io/revision": "main@sha1:0123456789abcdef",
    },
  };
}

function eventRecords(): CapturedLogRecord[] {
  return exportedRecords.filter(
    (record) => record.attributes?.["flux.cluster"] !== undefined,
  );
}

let initialSigtermListeners: Function[] = [];
let initialSigintListeners: Function[] = [];
let initialUnhandledRejectionListeners: Function[] = [];
let initialUncaughtExceptionListeners: Function[] = [];

beforeEach(() => {
  process.env.OPENTELEMETRY_TEST_EXPORT = "true";
  jest.clearAllMocks();
  exporterOptions.length = 0;
  exportedRecords.length = 0;
  resetConfig();
  initialSigtermListeners = process.listeners("SIGTERM");
  initialSigintListeners = process.listeners("SIGINT");
  initialUnhandledRejectionListeners = process.listeners("unhandledRejection");
  initialUncaughtExceptionListeners = process.listeners("uncaughtException");
});

afterEach(async () => {
  await OTelLogger().shutdown();
  await OTelTracer()?.shutdown?.();
  await OTelMeter()?.shutdown?.();
  for (const listener of process.listeners("SIGTERM")) {
    if (!initialSigtermListeners.includes(listener)) {
      process.removeListener("SIGTERM", listener);
    }
  }
  for (const listener of process.listeners("SIGINT")) {
    if (!initialSigintListeners.includes(listener)) {
      process.removeListener("SIGINT", listener);
    }
  }
  for (const listener of process.listeners("unhandledRejection")) {
    if (!initialUnhandledRejectionListeners.includes(listener)) {
      process.removeListener("unhandledRejection", listener);
    }
  }
  for (const listener of process.listeners("uncaughtException")) {
    if (!initialUncaughtExceptionListeners.includes(listener)) {
      process.removeListener("uncaughtException", listener);
    }
  }
  jest.restoreAllMocks();
});

describe("OTLP log export", () => {
  it("exports the documented body, attributes, severity and timestamp", async () => {
    const fastify = await start();
    try {
      expect(exporterOptions[0]).toMatchObject({ url: COLLECTOR_URL });

      const response = await fastify.inject({
        method: "POST",
        url: "/",
        payload: fullFluxPayload(),
      });
      expect(response.statusCode).toBe(200);

      await OTelLogger().forceFlush();

      const records = eventRecords();
      expect(records).toHaveLength(1);
      const record = records[0];

      expect(record.body).toBe(
        "production-us-east-1: ReconciliationSucceeded - Deployment my-app applied successfully",
      );
      expect(record.severityText).toBe("INFO");
      expect(record.severityNumber).toBe(SeverityNumber.INFO);
      expect(record.attributes).toMatchObject({
        "flux.cluster": "production-us-east-1",
        "flux.reason": "ReconciliationSucceeded",
        "flux.severity": "info",
        "flux.object.kind": "Kustomization",
        "flux.object.name": "apps",
        "flux.object.namespace": "flux-system",
        "flux.object.apiVersion": "kustomize.toolkit.fluxcd.io/v1",
        "flux.object.uid": "3f9a2b1c-0000-0000-0000-000000000001",
        "flux.revision": "main@sha1:0123456789abcdef",
        "flux.reporting_controller": "kustomize-controller",
      });
      expect(record.attributes?.["flux.message.truncated"]).toBeUndefined();
      expect(record.attributes?.["flux.attributes.truncated"]).toBeUndefined();

      expect(record.attributes?.["trace.id"]).toMatch(/^[0-9a-f]{32}$/);
      expect(record.attributes?.["span.id"]).toMatch(/^[0-9a-f]{16}$/);
      expect(record.attributes?.["trace.id"]).toBe(record.spanContext?.traceId);
      expect(record.attributes?.["span.id"]).toBe(record.spanContext?.spanId);

      const ts = Date.parse(EVENT_TIMESTAMP);
      expect(record.hrTime?.[0]).toBe(Math.floor(ts / 1000));
      expect(record.hrTime?.[1]).toBe((ts % 1000) * 1_000_000);
    } finally {
      await fastify.close();
    }
  });

  it("maps info, warn and error severities to OTel severities", async () => {
    const fastify = await start();
    try {
      const severities = ["info", "warning", "error"];
      for (const severity of severities) {
        const response = await fastify.inject({
          method: "POST",
          url: "/",
          payload: { ...fullFluxPayload(), severity },
        });
        expect(response.statusCode).toBe(200);
      }

      await OTelLogger().forceFlush();

      const records = eventRecords();
      expect(records).toHaveLength(3);
      expect(records[0].severityText).toBe("INFO");
      expect(records[0].severityNumber).toBe(SeverityNumber.INFO);
      expect(records[1].severityText).toBe("WARN");
      expect(records[1].severityNumber).toBe(SeverityNumber.WARN);
      expect(records[2].severityText).toBe("ERROR");
      expect(records[2].severityNumber).toBe(SeverityNumber.ERROR);
    } finally {
      await fastify.close();
    }
  });

  it("sets the truncation attributes for oversized inputs", async () => {
    const fastify = await start();
    try {
      const response = await fastify.inject({
        method: "POST",
        url: "/",
        payload: {
          ...fullFluxPayload(),
          message: "m".repeat(17_000),
          reason: "r".repeat(300),
        },
      });
      expect(response.statusCode).toBe(200);

      await OTelLogger().forceFlush();

      const records = eventRecords();
      expect(records).toHaveLength(1);
      const record = records[0];

      expect(record.attributes?.["flux.message.truncated"]).toBe(true);
      expect(record.attributes?.["flux.attributes.truncated"]).toBe(true);
      expect(String(record.attributes?.["flux.reason"]).length).toBe(256);
      expect(String(record.body).length).toBe(
        "production-us-east-1: ".length + 256 + " - ".length + 16 * 1024,
      );
    } finally {
      await fastify.close();
    }
  });

  it("rejects startup for an invalid logs collector URL", async () => {
    resetConfig({ OPENTELEMETRY_COLLECTOR_HTTP_LOGS: "ftp://collector.test/v1/logs" });

    await expect(start()).rejects.toThrow(
      /OPENTELEMETRY_COLLECTOR_HTTP_LOGS must be a valid http\(s\) URL/,
    );
    expect(exportedRecords).toHaveLength(0);
  });

  it("exits 1 when the logs collector URL is invalid", async () => {
    resetConfig({ OPENTELEMETRY_COLLECTOR_HTTP_LOGS: "ftp://collector.test/v1/logs" });
    const exit = jest.fn();

    await main({ exit });

    expect(exit).toHaveBeenCalledWith(1);
    expect(exit).not.toHaveBeenCalledWith(0);
    expect(exportedRecords).toHaveLength(0);
  });
});
