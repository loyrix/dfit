import type { FastifyInstance } from "fastify";
import {
  nutritionMemoryEntrySchema,
  nutritionMemoryResponseSchema,
  updateNutritionMemoryRequestSchema,
  type NutritionMemoryResponse,
} from "@logmyplate/contracts";
import type { AppRepository, UserNutritionMemory } from "../repositories/app-repository.js";

const toResponse = (memory: UserNutritionMemory): NutritionMemoryResponse =>
  nutritionMemoryResponseSchema.parse({
    memory: {
      ...memory,
      updatedAt: memory.updatedAt ? new Date(memory.updatedAt).toISOString() : null,
    },
  });

/** Lets the user see, correct and delete what the nutritionist remembers. */
export const registerNutritionMemoryRoutes = async (
  app: FastifyInstance,
  repository: AppRepository,
): Promise<void> => {
  app.get("/v1/chat/nutritionist/memory", async () =>
    toResponse(await repository.getUserNutritionMemory()),
  );

  app.patch("/v1/chat/nutritionist/memory", async (request, reply) => {
    const parsed = updateNutritionMemoryRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "invalid_nutrition_memory",
        message: "That could not be saved. Please check what you entered.",
      });
    }
    return toResponse(await repository.upsertUserNutritionMemory(parsed.data));
  });

  // Also how the app stores an allergy once the user has confirmed it.
  app.post("/v1/chat/nutritionist/memory/entries", async (request, reply) => {
    const parsed = nutritionMemoryEntrySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "invalid_nutrition_memory",
        message: "That could not be saved. Please check what you entered.",
      });
    }
    const result = await repository.addNutritionMemoryEntries([parsed.data]);
    if (result.rejected.length > 0) {
      return reply.status(409).send({
        error: "nutrition_memory_full",
        message: "This list is full. Remove something before adding more.",
      });
    }
    return toResponse(result.memory);
  });

  app.delete("/v1/chat/nutritionist/memory", async (_request, reply) => {
    await repository.clearUserNutritionMemory();
    return reply.status(204).send();
  });
};
