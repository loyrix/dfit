import 'package:flutter/material.dart';

import '../models/nutrition_memory.dart';
import '../theme/logmyplate_colors.dart';
import '../theme/logmyplate_spacing.dart';
import '../theme/logmyplate_theme.dart';
import 'glass/glass_cards.dart';
import 'premium_button.dart';

/// Tells the user what was just remembered, with a way to see and undo it.
class ChatMemorySavedNote extends StatelessWidget {
  const ChatMemorySavedNote({
    super.key,
    required this.entries,
    required this.onView,
  });

  final List<NutritionMemoryEntry> entries;
  final VoidCallback onView;

  @override
  Widget build(BuildContext context) {
    final colors = context.logmyplate;
    return Row(
      children: [
        Icon(
          Icons.bookmark_added_outlined,
          size: 16,
          color: colors.textSecondary,
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            'Saved to memory: ${entries.map((entry) => entry.value).join(', ')}',
            style: Theme.of(
              context,
            ).textTheme.labelSmall?.copyWith(color: colors.textSecondary),
          ),
        ),
        TextButton(onPressed: onView, child: const Text('View')),
      ],
    );
  }
}

/// Allergies are only stored after an explicit yes. The assistant may already
/// have said it "noted" one, so this states plainly that it is not saved.
class ChatAllergyPrompt extends StatelessWidget {
  const ChatAllergyPrompt({
    super.key,
    required this.entry,
    required this.saving,
    required this.onConfirm,
    required this.onDecline,
    this.error,
  });

  final NutritionMemoryEntry entry;
  final bool saving;
  final String? error;
  final VoidCallback onConfirm;
  final VoidCallback onDecline;

  @override
  Widget build(BuildContext context) {
    final colors = context.logmyplate;
    final textTheme = Theme.of(context).textTheme;
    return LiteGlassCard(
      padding: const EdgeInsets.all(LogMyPlateSpacing.cardPadding),
      borderRadius: BorderRadius.circular(LogMyPlateSpacing.cardBorderRadius),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Save this allergy or intolerance?',
            style: textTheme.titleMedium?.copyWith(color: colors.textPrimary),
          ),
          const SizedBox(height: 6),
          Text(
            entry.value,
            style: textTheme.bodyLarge?.copyWith(
              color: colors.textPrimary,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Not saved yet. Save it so your nutritionist takes it into account in future chats.',
            style: textTheme.bodySmall?.copyWith(
              color: colors.textSecondary,
              height: 1.35,
            ),
          ),
          if (error != null) ...[
            const SizedBox(height: 8),
            Text(
              error!,
              style: textTheme.bodySmall?.copyWith(
                color: LogMyPlateColors.destructive,
              ),
            ),
          ],
          const SizedBox(height: LogMyPlateSpacing.itemSpacing),
          PremiumButton(
            onPressed: saving ? null : onConfirm,
            child: Text(saving ? 'Saving...' : 'Yes, save it'),
          ),
          TextButton(
            onPressed: saving ? null : onDecline,
            child: const Text('Not now'),
          ),
        ],
      ),
    );
  }
}
