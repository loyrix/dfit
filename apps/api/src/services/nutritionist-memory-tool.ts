import {
  nutritionMemoryEntrySchema,
  type ChatMemoryUpdate,
  type NutritionMemoryEntry,
} from "@logmyplate/contracts";
import type { UserNutritionMemory } from "../repositories/app-repository.js";
import type { ChatToolDeclaration } from "./chat-ai-provider.js";
import { isInNutritionMemory } from "./nutritionist-analytics.js";

export const REMEMBER_PREFERENCE_TOOL_NAME = "remember_preference";

const MAX_ENTRIES_PER_MESSAGE = 5;

/** Offered only to app versions where the user can see and delete what is stored. */
export const REMEMBER_PREFERENCE_TOOL: ChatToolDeclaration = {
  name: REMEMBER_PREFERENCE_TOOL_NAME,
  description:
    "Note a lasting food preference, allergy, disliked food or eating goal that the user states about themselves in their latest message, so future chats can respect it. Call once per item. Do not call it for questions, one-off choices such as what they want today, guesses from their meal logs, other people's preferences, or anything already in userMemory. Never use it for medical conditions, medicines, pregnancy, weight or other personal details. Still answer the user's message afterwards.",
  parameters: {
    type: "OBJECT",
    properties: {
      category: {
        type: "STRING",
        description:
          "allergy covers allergies and intolerances. coaching_note covers lasting eating goals and habits.",
        enum: ["dietary_preference", "allergy", "disliked_food", "coaching_note"],
      },
      value: {
        type: "STRING",
        description:
          "Short English label, for example Vegetarian, Peanuts, Okra or Eat more fiber.",
      },
      person: {
        type: "STRING",
        description:
          "Whose preference this is. someone_else covers a partner, child, parent, friend or guest.",
        enum: ["user", "someone_else"],
      },
      userQuote: {
        type: "STRING",
        description: "The exact words from the user's latest message that state this.",
      },
    },
    required: ["category", "value", "person", "userQuote"],
  },
};

const normalize = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

const ALLERGY_WORDS = /allerg|intoleran|anaphyla|c(?:o)?eliac|एलर्जी|एलर्जिक/iu;

/**
 * Collects what one message asks to remember. Nothing is stored here: the route
 * saves it only once the reply has succeeded.
 */
export class NutritionMemoryCollector {
  private readonly saved: NutritionMemoryEntry[] = [];
  private readonly needsConfirmation: NutritionMemoryEntry[] = [];

  constructor(
    private readonly userMessage: string,
    private readonly memory: UserNutritionMemory,
  ) {}

  /** Handles one tool call. Arguments are model output, so they are not trusted. */
  collect(args: Record<string, unknown>): Record<string, unknown> {
    const parsed = nutritionMemoryEntrySchema.safeParse(args);
    if (!parsed.success) return { error: "category and a short value are required." };

    if (args.person !== "user") {
      return { error: "Not noted: only the user's own preferences are kept. Just answer them." };
    }

    // Without this, a preference guessed from meal logs could be stored as fact.
    const quote = typeof args.userQuote === "string" ? normalize(args.userQuote) : "";
    if (!quote || !` ${normalize(this.userMessage)} `.includes(` ${quote} `)) {
      return { error: "Not noted: userQuote must be the user's own words from this message." };
    }

    const value = parsed.data.value.replace(/\s+/g, " ");
    // An allergy filed as a preference would skip the user's confirmation.
    const isAllergy = parsed.data.category === "allergy" || ALLERGY_WORDS.test(`${value} ${quote}`);
    const entry: NutritionMemoryEntry = {
      category: isAllergy ? "allergy" : parsed.data.category,
      value,
    };

    const list = isAllergy ? this.needsConfirmation : this.saved;
    const alreadyNoted =
      isInNutritionMemory(this.memory, entry) ||
      list.some(
        (other) =>
          other.category === entry.category &&
          other.value.toLowerCase() === entry.value.toLowerCase(),
      );
    if (!alreadyNoted) {
      if (this.saved.length + this.needsConfirmation.length >= MAX_ENTRIES_PER_MESSAGE) {
        return { error: "Not noted: too many items in one message." };
      }
      list.push(entry);
    }

    return isAllergy && !alreadyNoted
      ? {
          status: "needs_confirmation",
          note: "Nothing is stored yet; the app will ask the user to confirm. Take it into account in your answer, but never say you noted, saved or will remember it.",
        }
      : {
          status: "noted",
          note: "The app tells the user. Answer their message without mentioning notes, saving or remembering.",
        };
  }

  result(): ChatMemoryUpdate {
    return { saved: [...this.saved], needsConfirmation: [...this.needsConfirmation] };
  }
}
