import 'package:flutter/foundation.dart';

import '../models/nutrition_memory.dart';
import '../services/logmyplate_api_client.dart';

class NutritionMemoryController extends ChangeNotifier {
  NutritionMemoryController({required LogMyPlateApiClient apiClient})
    : _apiClient = apiClient;

  final LogMyPlateApiClient _apiClient;
  bool _disposed = false;

  NutritionMemory? _memory;
  NutritionMemory? get memory => _memory;

  bool _loading = false;
  bool get loading => _loading;

  bool _saving = false;
  bool get saving => _saving;

  Future<void> load() async {
    _loading = true;
    _notify();
    try {
      _memory = await _apiClient.getNutritionMemory();
    } catch (_) {
      _memory = null;
    } finally {
      _loading = false;
      _notify();
    }
  }

  /// Each of these returns null on success, or a message to show the user.
  Future<String?> setEnabled(bool enabled) => _save(
    () => _apiClient.updateNutritionMemory({'enabled': enabled}),
    failure: 'Could not change this setting. Please try again.',
  );

  Future<String?> add(NutritionMemoryEntry entry) => _save(
    () => _apiClient.addNutritionMemoryEntry(entry),
    failure: 'Could not save this. Please try again.',
  );

  Future<String?> remove(NutritionMemoryEntry entry) => _save(() async {
    // The API replaces the whole list, so start from the latest one. The copy
    // on screen may be missing an allergy just added from chat.
    final latest = await _apiClient.getNutritionMemory();
    return _apiClient.updateNutritionMemory({
      NutritionMemory.listKeyFor(entry.category): latest
          .valuesOf(entry.category)
          .where((value) => value != entry.value)
          .toList(),
    });
  }, failure: 'Could not remove this. Please try again.');

  Future<String?> deleteAll() => _save(() async {
    await _apiClient.deleteNutritionMemory();
    return NutritionMemory(
      enabled: _memory?.enabled ?? true,
      entries: const {},
    );
  }, failure: 'Could not delete your saved details. Please try again.');

  Future<String?> _save(
    Future<NutritionMemory> Function() request, {
    required String failure,
  }) async {
    if (_saving) return null;
    _saving = true;
    _notify();
    try {
      _memory = await request();
      return null;
    } on LogMyPlateApiException catch (error) {
      return error.errorCode == 'nutrition_memory_full'
          ? error.message ?? failure
          : failure;
    } catch (_) {
      return failure;
    } finally {
      _saving = false;
      _notify();
    }
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
