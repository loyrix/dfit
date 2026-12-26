import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppRepository } from "../repositories/app-repository.js";

const mutatingMethods = new Set(["POST", "PATCH", "PUT", "DELETE"]);

const skipsIdempotency = (request: FastifyRequest): boolean => {
  if (request.url.startsWith("/v1/auth/")) return true;
  if (request.method === "PUT" && request.url === "/v1/devices/push-token") return true;
  if (request.method === "POST" && request.url === "/v1/profiles/me/deactivate") return true;
  if (request.method === "DELETE" && request.url === "/v1/profiles/me") return true;
  if (request.method === "POST" && request.url === "/v1/subscription/revenuecat/webhook") {
    return true;
  }
  if (request.method === "POST" && request.url.startsWith("/v1/chat/")) return true;
  // Safe to repeat, and a stored response would keep allergies after deletion.
  if (request.url.split("?")[0] === "/v1/chat/nutritionist/memory") return true;
  // Deleting nutritionist chat sessions is naturally idempotent (removing
  // already-removed ids is a no-op) and the mobile client sends no key here.
  if (request.method === "DELETE" && request.url.startsWith("/v1/chat/")) return true;
  return false;
};

export const registerIdempotency = async (
  app: FastifyInstance,
  repository: AppRepository,
): Promise<void> => {
  app.addHook("preHandler", async (request, reply) => {
    if (!mutatingMethods.has(request.method)) return;
    if (skipsIdempotency(request)) return;

    const key = request.headers["idempotency-key"];
    if (!key || Array.isArray(key)) {
      await reply.status(400).send({
        error: "missing_idempotency_key",
        message: "Mutating requests require an Idempotency-Key header.",
      });
      return;
    }

    const cached = await repository.getIdempotent(key);
    if (cached) {
      await reply.status(cached.responseStatus).send(cached.responseBody);
      return;
    }
  });

  app.addHook("onSend", async (request: FastifyRequest, reply: FastifyReply, payload) => {
    if (!mutatingMethods.has(request.method)) return payload;
    if (skipsIdempotency(request)) return payload;

    const key = request.headers["idempotency-key"];
    if (!key || Array.isArray(key) || reply.statusCode >= 500) return payload;
    if (request.url === "/v1/ads/rewarded/complete" && reply.statusCode === 409) {
      return payload;
    }

    try {
      await repository.setIdempotent(
        key,
        {
          responseStatus: reply.statusCode,
          responseBody: payload ? JSON.parse(String(payload)) : null,
        },
        request.method,
        request.url,
      );
    } catch {
      await repository.setIdempotent(
        key,
        {
          responseStatus: reply.statusCode,
          responseBody: payload,
        },
        request.method,
        request.url,
      );
    }

    return payload;
  });
};
