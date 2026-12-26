import { z } from "zod";

export const NUTRITION_MEMORY_MAX_ENTRY_LENGTH = 120;
/** New entries stop here, which leaves room to merge two profiles without losing any. */
export const NUTRITION_MEMORY_MAX_NEW_ENTRIES = 50;
export const NUTRITION_MEMORY_MAX_ENTRIES = 100;

export const nutritionMemoryCategorySchema = z.enum([
  "dietary_preference",
  "allergy",
  "disliked_food",
  "coaching_note",
]);
export type NutritionMemoryCategory = z.infer<typeof nutritionMemoryCategorySchema>;

const memoryValueSchema = z.string().trim().min(1).max(NUTRITION_MEMORY_MAX_ENTRY_LENGTH);
const memoryListSchema = z.array(memoryValueSchema).max(NUTRITION_MEMORY_MAX_ENTRIES);

export const nutritionMemoryEntrySchema = z.object({
  category: nutritionMemoryCategorySchema,
  value: memoryValueSchema,
});
export type NutritionMemoryEntry = z.infer<typeof nutritionMemoryEntrySchema>;

export const nutritionMemoryResponseSchema = z.object({
  memory: z.object({
    enabled: z.boolean(),
    dietaryPreferences: z.array(z.string()),
    allergies: z.array(z.string()),
    dislikedFoods: z.array(z.string()),
    coachingNotes: z.array(z.string()),
    updatedAt: z.string().datetime({ offset: true }).nullable(),
  }),
});
export type NutritionMemoryResponse = z.infer<typeof nutritionMemoryResponseSchema>;

/** Each list that is sent replaces the stored one. Lists left out are unchanged. */
export const updateNutritionMemoryRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    dietaryPreferences: memoryListSchema.optional(),
    allergies: memoryListSchema.optional(),
    dislikedFoods: memoryListSchema.optional(),
    coachingNotes: memoryListSchema.optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "Send at least one field to update.",
  });
export type UpdateNutritionMemoryRequest = z.infer<typeof updateNutritionMemoryRequestSchema>;

export const chatMemoryUpdateSchema = z.object({
  /** Already stored. */
  saved: z.array(nutritionMemoryEntrySchema),
  /** Not stored. The app asks the user, then adds the entry if they agree. */
  needsConfirmation: z.array(nutritionMemoryEntrySchema),
});
export type ChatMemoryUpdate = z.infer<typeof chatMemoryUpdateSchema>;
