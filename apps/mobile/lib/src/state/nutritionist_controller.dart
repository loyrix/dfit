import 'package:flutter/foundation.dart';

import '../models/chat.dart';
import '../models/nutrition_memory.dart';
import '../services/logmyplate_api_client.dart';

class NutritionistController extends ChangeNotifier {
  NutritionistController({required LogMyPlateApiClient apiClient})
    : _apiClient = apiClient;

  final LogMyPlateApiClient _apiClient;

  LogMyPlateApiClient get apiClient => _apiClient;

  bool _readOnly = false;
  bool get readOnly => _readOnly;

  String? _sessionId;
  String? get sessionId => _sessionId;

  final List<ChatMessage> _messages = [];
  List<ChatMessage> get messages => List.unmodifiable(_messages);

  List<String> _suggestedFollowUps = [];
  List<String> get suggestedFollowUps => _suggestedFollowUps;

  bool _creatingSession = false;
  bool get creatingSession => _creatingSession;

  bool _sendingMessage = false;
  bool get sendingMessage => _sendingMessage;

  bool _loadingHistory = false;
  bool get loadingHistory => _loadingHistory;

  int _turnNumber = 0;
  int get turnNumber => _turnNumber;

  int _maxTurns = 15;
  int get maxTurns => _maxTurns;

  int _sessionsUsedToday = 0;
  int get sessionsUsedToday => _sessionsUsedToday;

  int _maxSessionsPerDay = 0;
  int get maxSessionsPerDay => _maxSessionsPerDay;

  /// Whether leaving now means the user has no sessions left today.
  ///
  /// A session is spent the moment it is opened, so exiting does not refund it
  /// — the exit sheet says so rather than implying they can just come back.
  bool get sessionsExhausted =>
      _maxSessionsPerDay > 0 && _sessionsUsedToday >= _maxSessionsPerDay;

  int get sessionsRemainingToday => _maxSessionsPerDay <= 0
      ? 0
      : (_maxSessionsPerDay - _sessionsUsedToday).clamp(0, 999);

  bool get sessionComplete => !_readOnly && _turnNumber >= _maxTurns;

  String? _error;
  String? get error => _error;

  bool _premiumRequired = false;
  bool get premiumRequired => _premiumRequired;

  /// Remembered since the user's last message.
  List<NutritionMemoryEntry> _savedToMemory = [];
  List<NutritionMemoryEntry> get savedToMemory =>
      List.unmodifiable(_savedToMemory);

  /// Allergies waiting for a yes or no. Kept across messages until answered.
  final List<NutritionMemoryEntry> _pendingAllergies = [];
  final List<NutritionMemoryEntry> _declinedAllergies = [];
  NutritionMemoryEntry? get pendingAllergy => _pendingAllergies.firstOrNull;

  bool _savingAllergy = false;
  bool get savingAllergy => _savingAllergy;

  String? _allergyError;
  String? get allergyError => _allergyError;

  Future<void> confirmAllergy() async {
    final entry = pendingAllergy;
    if (entry == null || _savingAllergy) return;
    _savingAllergy = true;
    _allergyError = null;
    notifyListeners();
    try {
      await _apiClient.addNutritionMemoryEntry(entry);
      if (_pendingAllergies.remove(entry)) {
        _savedToMemory = [..._savedToMemory, entry];
      }
    } on LogMyPlateApiException catch (e) {
      _allergyError = e.errorCode == 'nutrition_memory_full'
          ? 'Your allergy list is full. Remove one from Nutritionist memory first.'
          : 'Could not save this. Please try again.';
    } catch (e) {
      _allergyError = 'Could not save this. Check your network and try again.';
    } finally {
      _savingAllergy = false;
      notifyListeners();
    }
  }

  void declineAllergy() {
    if (_pendingAllergies.isEmpty || _savingAllergy) return;
    _declinedAllergies.add(_pendingAllergies.removeAt(0));
    _allergyError = null;
    notifyListeners();
  }

  void _applyMemoryUpdate(ChatMemoryUpdate update) {
    _savedToMemory = update.saved;
    for (final entry in update.needsConfirmation) {
      final alreadyAsked = [
        ..._pendingAllergies,
        ..._declinedAllergies,
      ].any(entry.matches);
      if (!alreadyAsked) _pendingAllergies.add(entry);
    }
  }

  void _resetMemoryPrompts() {
    _savedToMemory = [];
    _pendingAllergies.clear();
    _declinedAllergies.clear();
    _allergyError = null;
  }

  bool _disposed = false;

  /// A save can finish after the chat is closed.
  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }

  Future<void> loadExistingSession(String sessionId) async {
    _loadingHistory = true;
    _readOnly = true;
    _error = null;
    _premiumRequired = false;
    notifyListeners();

    try {
      final history = await _apiClient.getNutritionistSessionMessages(
        sessionId,
      );
      _sessionId = sessionId;
      _messages.clear();
      _messages.addAll(history.messages);
      _resetMemoryPrompts();
      _turnNumber = history.turnCount;
      _maxTurns = history.maxTurns;
      _suggestedFollowUps = [];
    } on LogMyPlateApiException catch (e) {
      if (e.errorCode == 'session_not_found') {
        _premiumRequired = true;
      }
      _error = _parseError(e);
    } catch (e) {
      _error = 'Could not load chat history.';
    } finally {
      _loadingHistory = false;
      notifyListeners();
    }
  }

  Future<void> startSession({String? focusMealId}) async {
    _creatingSession = true;
    _error = null;
    _premiumRequired = false;
    notifyListeners();

    try {
      final chatSession = await _apiClient.createNutritionistSession(
        focusMealId: focusMealId,
      );
      _readOnly = false;
      _sessionId = chatSession.sessionId;
      _messages.clear();
      _messages.add(chatSession.welcomeMessage);
      _resetMemoryPrompts();
      _suggestedFollowUps = chatSession.suggestedPrompts;
      _turnNumber = 0;
      _maxTurns = chatSession.maxTurns;
      _sessionsUsedToday = chatSession.sessionsUsedToday;
      _maxSessionsPerDay = chatSession.maxSessionsPerDay;
    } on LogMyPlateApiException catch (e) {
      if (e.errorCode == 'free_allowance_exhausted') {
        _premiumRequired = true;
      }
      _error = _parseError(e);
    } catch (e) {
      _error = 'Could not connect. Check your network.';
    } finally {
      _creatingSession = false;
      notifyListeners();
    }
  }

  Future<void> sendMessage(String text) async {
    if (_sessionId == null || _readOnly || sessionComplete || _sendingMessage) {
      return;
    }

    final userMessage = ChatMessage(
      role: ChatMessageRole.user,
      content: text,
      createdAt: DateTime.now(),
    );
    _messages.add(userMessage);
    _sendingMessage = true;
    _error = null;
    _suggestedFollowUps = [];
    _savedToMemory = [];
    notifyListeners();

    try {
      final reply = await _apiClient.sendNutritionistMessage(
        sessionId: _sessionId!,
        message: text,
      );
      _messages.add(reply.reply);
      _applyMemoryUpdate(reply.memory);
      _suggestedFollowUps = reply.suggestedFollowUps;
      _turnNumber = reply.turnNumber;
      _maxTurns = reply.maxTurns;
      _sessionsUsedToday = reply.sessionsUsedToday;
      _maxSessionsPerDay = reply.maxSessionsPerDay;
    } on LogMyPlateApiException catch (e) {
      _error = _parseError(e);
    } catch (e) {
      _error = 'Could not connect. Check your network.';
    } finally {
      _sendingMessage = false;
      notifyListeners();
    }
  }

  void clearError() {
    _error = null;
    _premiumRequired = false;
    notifyListeners();
  }

  String _parseError(LogMyPlateApiException e) {
    if (e.errorCode == 'free_allowance_exhausted') {
      return 'You\'ve exhausted your free usage. Subscribe to Premium for unlimited access.';
    }
    if (e.errorCode == 'daily_session_limit_reached') {
      return 'Daily chat limit reached. Try again tomorrow.';
    }
    if (e.errorCode == 'session_not_found' ||
        e.errorCode == 'session_expired') {
      return 'Session expired or not found. Start a new chat.';
    }
    if (e.errorCode == 'turn_limit_reached') {
      return 'This session is complete. Start a new chat.';
    }
    return e.message ?? 'Something went wrong.';
  }
}
