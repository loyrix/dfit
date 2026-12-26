enum NutritionMemoryCategory {
  allergy('allergy', 'Allergies'),
  dietaryPreference('dietary_preference', 'Diet'),
  dislikedFood('disliked_food', 'Foods you avoid'),
  coachingNote('coaching_note', 'Goals');

  const NutritionMemoryCategory(this.apiValue, this.title);

  final String apiValue;
  final String title;
}

class NutritionMemoryEntry {
  const NutritionMemoryEntry({required this.category, required this.value});

  final NutritionMemoryCategory category;
  final String value;

  /// Null for a category this app version does not know, so a newer API cannot
  /// break the chat reply it arrives with.
  static NutritionMemoryEntry? tryParse(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final value = json['value'];
    if (value is! String || value.trim().isEmpty) return null;
    for (final category in NutritionMemoryCategory.values) {
      if (category.apiValue == json['category']) {
        return NutritionMemoryEntry(category: category, value: value);
      }
    }
    return null;
  }

  Map<String, dynamic> toJson() => {
    'category': category.apiValue,
    'value': value,
  };

  bool matches(NutritionMemoryEntry other) =>
      category == other.category &&
      value.toLowerCase() == other.value.toLowerCase();
}

/// What one chat message added to memory, or could add once the user agrees.
class ChatMemoryUpdate {
  const ChatMemoryUpdate({
    this.saved = const [],
    this.needsConfirmation = const [],
  });

  final List<NutritionMemoryEntry> saved;
  final List<NutritionMemoryEntry> needsConfirmation;

  factory ChatMemoryUpdate.fromJson(Object? json) {
    if (json is! Map<String, dynamic>) return const ChatMemoryUpdate();
    return ChatMemoryUpdate(
      saved: _entries(json['saved']),
      needsConfirmation: _entries(json['needsConfirmation']),
    );
  }

  static List<NutritionMemoryEntry> _entries(Object? json) => json is List
      ? json.map(NutritionMemoryEntry.tryParse).nonNulls.toList()
      : const [];
}

class NutritionMemory {
  const NutritionMemory({required this.enabled, required this.entries});

  final bool enabled;
  final Map<NutritionMemoryCategory, List<String>> entries;

  List<String> valuesOf(NutritionMemoryCategory category) =>
      entries[category] ?? const [];

  bool get isEmpty => entries.values.every((values) => values.isEmpty);

  factory NutritionMemory.fromJson(Map<String, dynamic> json) {
    final memory = json['memory'] as Map<String, dynamic>;
    return NutritionMemory(
      enabled: memory['enabled'] as bool,
      entries: {
        for (final category in NutritionMemoryCategory.values)
          category: (memory[listKeyFor(category)] as List<dynamic>)
              .cast<String>()
              .toList(),
      },
    );
  }

  static String listKeyFor(NutritionMemoryCategory category) =>
      switch (category) {
        NutritionMemoryCategory.allergy => 'allergies',
        NutritionMemoryCategory.dietaryPreference => 'dietaryPreferences',
        NutritionMemoryCategory.dislikedFood => 'dislikedFoods',
        NutritionMemoryCategory.coachingNote => 'coachingNotes',
      };
}
