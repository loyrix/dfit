import 'package:flutter/material.dart';

import '../models/nutrition_memory.dart';
import '../services/logmyplate_api_client.dart';
import '../state/nutrition_memory_controller.dart';
import '../theme/logmyplate_colors.dart';
import '../theme/logmyplate_spacing.dart';
import '../theme/logmyplate_theme.dart';
import '../widgets/glass/glass_cards.dart';
import '../widgets/glass/glass_wrapper.dart';
import '../widgets/logmyplate_background.dart';
import '../widgets/logmyplate_notice.dart';
import '../widgets/premium_button.dart';
import '../widgets/primitive_icons.dart';

class NutritionMemoryScreen extends StatefulWidget {
  const NutritionMemoryScreen({super.key, required this.apiClient});

  final LogMyPlateApiClient apiClient;

  @override
  State<NutritionMemoryScreen> createState() => _NutritionMemoryScreenState();
}

class _NutritionMemoryScreenState extends State<NutritionMemoryScreen> {
  late final NutritionMemoryController _controller = NutritionMemoryController(
    apiClient: widget.apiClient,
  );

  @override
  void initState() {
    super.initState();
    _controller.load();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _run(Future<String?> action, {String? success}) async {
    final error = await action;
    if (!mounted) return;
    if (error != null) {
      LogMyPlateNotice.show(
        context,
        tone: LogMyPlateNoticeTone.error,
        title: 'Not saved',
        message: error,
      );
    } else if (success != null) {
      LogMyPlateNotice.show(
        context,
        tone: LogMyPlateNoticeTone.success,
        title: success,
      );
    }
  }

  Future<void> _add(NutritionMemoryCategory category) async {
    final value = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _AddEntrySheet(category: category),
    );
    if (value == null || !mounted) return;
    await _run(
      _controller.add(NutritionMemoryEntry(category: category, value: value)),
    );
  }

  Future<void> _deleteAll() async {
    final confirmed = await showModalBottomSheet<bool>(
      context: context,
      backgroundColor: Colors.transparent,
      builder: (_) => const _DeleteAllSheet(),
    );
    if (confirmed != true || !mounted) return;
    await _run(_controller.deleteAll(), success: 'Memory deleted');
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.logmyplate;
    return Scaffold(
      backgroundColor: colors.background,
      body: LogMyPlateAmbientBackground(
        child: SafeArea(
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(8, 8, 16, 8),
                child: Row(
                  children: [
                    IconButton(
                      tooltip: 'Back',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const BackMark(),
                    ),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(
                        'Nutritionist memory',
                        style: Theme.of(context).textTheme.titleLarge?.copyWith(
                          color: colors.textPrimary,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: AnimatedBuilder(
                  animation: _controller,
                  builder: (context, _) => _buildBody(colors),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildBody(LogMyPlateThemeColors colors) {
    final memory = _controller.memory;
    if (_controller.loading) {
      return const Center(child: CircularProgressIndicator());
    }
    if (memory == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                'Could not load your saved details.',
                textAlign: TextAlign.center,
                style: Theme.of(
                  context,
                ).textTheme.bodyLarge?.copyWith(color: colors.textSecondary),
              ),
              const SizedBox(height: 16),
              PremiumButton(
                onPressed: _controller.load,
                child: const Text('Try again'),
              ),
            ],
          ),
        ),
      );
    }

    final saving = _controller.saving;
    return ListView(
      padding: LogMyPlateSpacing.screenPadding,
      children: [
        LiteGlassCard(
          padding: const EdgeInsets.all(LogMyPlateSpacing.cardPadding),
          borderRadius: BorderRadius.circular(
            LogMyPlateSpacing.cardBorderRadius,
          ),
          child: MergeSemantics(
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Use memory in chats',
                        style: Theme.of(context).textTheme.titleMedium
                            ?.copyWith(color: colors.textPrimary),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        memory.enabled
                            ? 'Your AI Nutritionist uses the details below in new chats.'
                            : 'Off. Nothing is saved from chats, and the details below are not used in new chats.',
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: colors.textSecondary,
                          height: 1.35,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 12),
                Switch(
                  value: memory.enabled,
                  onChanged: saving
                      ? null
                      : (enabled) => _run(_controller.setEnabled(enabled)),
                ),
              ],
            ),
          ),
        ),
        for (final category in NutritionMemoryCategory.values) ...[
          const SizedBox(height: LogMyPlateSpacing.sectionSpacing),
          _CategoryCard(
            category: category,
            values: memory.valuesOf(category),
            saving: saving,
            onAdd: () => _add(category),
            onRemove: (value) => _run(
              _controller.remove(
                NutritionMemoryEntry(category: category, value: value),
              ),
            ),
          ),
        ],
        if (!memory.isEmpty) ...[
          const SizedBox(height: LogMyPlateSpacing.lgSpacing),
          TextButton(
            onPressed: saving ? null : _deleteAll,
            style: TextButton.styleFrom(
              foregroundColor: LogMyPlateColors.destructive,
            ),
            child: const Text('Delete everything'),
          ),
        ],
      ],
    );
  }
}

class _CategoryCard extends StatelessWidget {
  const _CategoryCard({
    required this.category,
    required this.values,
    required this.saving,
    required this.onAdd,
    required this.onRemove,
  });

  final NutritionMemoryCategory category;
  final List<String> values;
  final bool saving;
  final VoidCallback onAdd;
  final ValueChanged<String> onRemove;

  @override
  Widget build(BuildContext context) {
    final colors = context.logmyplate;
    final textTheme = Theme.of(context).textTheme;
    return LiteGlassCard(
      padding: const EdgeInsets.fromLTRB(14, 6, 6, 8),
      borderRadius: BorderRadius.circular(LogMyPlateSpacing.cardBorderRadius),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  category.title,
                  style: textTheme.titleMedium?.copyWith(
                    color: colors.textPrimary,
                  ),
                ),
              ),
              IconButton(
                key: ValueKey('memory-add-${category.apiValue}'),
                tooltip: 'Add to ${category.title}',
                onPressed: saving ? null : onAdd,
                icon: Icon(Icons.add_rounded, color: colors.textPrimary),
              ),
            ],
          ),
          if (values.isEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(
                'Nothing saved',
                style: textTheme.bodySmall?.copyWith(
                  color: colors.textTertiary,
                ),
              ),
            ),
          for (final value in values)
            Row(
              children: [
                Expanded(
                  child: Text(
                    value,
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.textPrimary,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'Remove $value',
                  onPressed: saving ? null : () => onRemove(value),
                  icon: Icon(
                    Icons.close_rounded,
                    size: 18,
                    color: colors.textSecondary,
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

class _AddEntrySheet extends StatefulWidget {
  const _AddEntrySheet({required this.category});

  final NutritionMemoryCategory category;

  @override
  State<_AddEntrySheet> createState() => _AddEntrySheetState();
}

class _AddEntrySheetState extends State<_AddEntrySheet> {
  final TextEditingController _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    final value = _controller.text.trim();
    if (value.isNotEmpty) Navigator.of(context).pop(value);
  }

  @override
  Widget build(BuildContext context) {
    final hint = switch (widget.category) {
      NutritionMemoryCategory.allergy => 'For example, peanuts',
      NutritionMemoryCategory.dietaryPreference => 'For example, vegetarian',
      NutritionMemoryCategory.dislikedFood => 'For example, okra',
      NutritionMemoryCategory.coachingNote => 'For example, eat more fiber',
    };
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(LogMyPlateSpacing.itemSpacing),
          child: LiteGlassCard(
            padding: const EdgeInsets.all(18),
            borderRadius: BorderRadius.circular(
              LogMyPlateSpacing.panelBorderRadius,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Add to ${widget.category.title}',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _controller,
                  autofocus: true,
                  // Matches NUTRITION_MEMORY_MAX_ENTRY_LENGTH in the API contract.
                  maxLength: 120,
                  textCapitalization: TextCapitalization.sentences,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _submit(),
                  decoration: InputDecoration(hintText: hint),
                ),
                const SizedBox(height: 8),
                PremiumButton(onPressed: _submit, child: const Text('Save')),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _DeleteAllSheet extends StatelessWidget {
  const _DeleteAllSheet();

  @override
  Widget build(BuildContext context) {
    final colors = context.logmyplate;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(LogMyPlateSpacing.itemSpacing),
        child: LiteGlassCard(
          padding: const EdgeInsets.all(18),
          borderRadius: BorderRadius.circular(
            LogMyPlateSpacing.panelBorderRadius,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Delete everything saved?',
                style: Theme.of(context).textTheme.titleMedium,
              ),
              const SizedBox(height: 6),
              Text(
                'This includes your allergies and cannot be undone. Your chat messages stay in Chat History until you delete them there.',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: colors.textSecondary,
                  height: 1.35,
                ),
              ),
              const SizedBox(height: LogMyPlateSpacing.sectionSpacing),
              PremiumButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: const Text('Yes, delete'),
              ),
              const SizedBox(height: 8),
              GlassWrapper(
                child: TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: const Text('Cancel'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
