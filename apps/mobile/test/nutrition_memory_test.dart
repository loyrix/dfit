import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:logmyplate_mobile/src/models/chat.dart';
import 'package:logmyplate_mobile/src/screens/nutrition_memory_screen.dart';
import 'package:logmyplate_mobile/src/screens/nutritionist_chat_screen.dart';
import 'package:logmyplate_mobile/src/screens/profile_screen.dart';
import 'package:logmyplate_mobile/src/services/app_build_info.dart';
import 'package:logmyplate_mobile/src/services/device_identity_store.dart';
import 'package:logmyplate_mobile/src/services/logmyplate_api_client.dart';
import 'package:logmyplate_mobile/src/state/nutritionist_controller.dart';
import 'package:logmyplate_mobile/src/theme/logmyplate_theme.dart';

const _memoryPath = '/v1/chat/nutritionist/memory';
const _peanuts = {'category': 'allergy', 'value': 'Peanuts'};
const _vegetarian = {'category': 'dietary_preference', 'value': 'Vegetarian'};

/// Behaves like the memory API, so tests check results rather than calls.
class _FakeApi {
  Map<String, dynamic> memory = {
    'enabled': true,
    'dietaryPreferences': <String>[],
    'allergies': <String>[],
    'dislikedFoods': <String>[],
    'coachingNotes': <String>[],
    'updatedAt': null,
  };
  Object? replyMemory;
  int turn = 0;
  bool failMemory = false;
  int? entryStatus;
  Completer<void>? holdEntry;
  final List<Map<String, dynamic>> sentMessages = [];

  late final client = LogMyPlateApiClient(
    baseUrl: 'http://api.test',
    loadDeviceIdentity: () async => const DeviceIdentity(
      installId: 'test-install',
      platform: 'ios',
      locale: 'en-IN',
      region: 'IN',
      timezone: 'Asia/Kolkata',
    ),
    loadAppBuildInfo: () async => const AppBuildInfo(
      platform: 'ios',
      version: '1.0.0',
      buildNumber: '12',
    ),
    loadAuthSession: () async => null,
    httpClient: MockClient(_handle),
  );

  Future<http.Response> _handle(http.Request request) async {
    final body = request.body.isEmpty
        ? <String, dynamic>{}
        : jsonDecode(request.body) as Map<String, dynamic>;
    final message = {
      'role': 'assistant',
      'content': 'Noted your allergy.',
      'createdAt': '2026-12-26T08:00:00.000Z',
    };
    switch ('${request.method} ${request.url.path}') {
      case 'POST /v1/chat/nutritionist/session':
        return _json({
          'sessionId': 's1',
          'welcomeMessage': {...message, 'content': 'Welcome'},
          'suggestedPrompts': <String>[],
          'usage': {
            'sessionsUsedToday': 1,
            'maxSessionsPerDay': 5,
            'maxTurns': 3,
          },
        });
      case 'POST /v1/chat/nutritionist/message':
        sentMessages.add(body);
        turn += 1;
        return _json({
          'sessionId': 's1',
          'reply': message,
          'suggestedFollowUps': <String>[],
          'memory': ?replyMemory,
          'usage': {
            'turnNumber': turn,
            'maxTurns': 3,
            'sessionsUsedToday': 1,
            'maxSessionsPerDay': 5,
          },
        });
      case 'POST $_memoryPath/entries':
        await holdEntry?.future;
        if (entryStatus != null) {
          return _json({'error': 'nutrition_memory_full'}, entryStatus!);
        }
        final key = body['category'] == 'allergy'
            ? 'allergies'
            : 'dislikedFoods';
        memory[key] = [...memory[key] as List, body['value'] as String];
      case 'PATCH $_memoryPath':
        memory = {...memory, ...body};
      case 'DELETE $_memoryPath':
        for (final key in memory.keys.toList()) {
          if (memory[key] is List) memory[key] = <String>[];
        }
        return http.Response('', 204);
    }
    if (failMemory) return _json({'error': 'down'}, 500);
    return _json({'memory': memory});
  }

  http.Response _json(Object body, [int status = 200]) =>
      http.Response(jsonEncode(body), status);
}

void main() {
  Future<NutritionistController> openChat(
    WidgetTester tester,
    _FakeApi api,
  ) async {
    final controller = NutritionistController(apiClient: api.client);
    await tester.pumpWidget(
      MaterialApp(
        theme: LogMyPlateTheme.light(),
        home: NutritionistChatScreen(controller: controller),
      ),
    );
    await _settle(tester);
    return controller;
  }

  Future<void> openMemory(WidgetTester tester, _FakeApi api) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: LogMyPlateTheme.light(),
        home: NutritionMemoryScreen(apiClient: api.client),
      ),
    );
    await _settle(tester);
  }

  group('chat', () {
    testWidgets('saves an allergy only after the user says yes', (
      tester,
    ) async {
      final api = _FakeApi()
        ..replyMemory = {
          'saved': [_vegetarian],
          'needsConfirmation': [_peanuts],
        };
      final controller = await openChat(tester, api);
      await controller.sendMessage('I am vegetarian and allergic to peanuts');
      await _settle(tester);

      expect(api.sentMessages.single['supportsMemory'], isTrue);
      expect(find.text('Saved to memory: Vegetarian'), findsOneWidget);
      expect(find.text('Save this allergy or intolerance?'), findsOneWidget);
      expect(find.textContaining('Not saved yet'), findsOneWidget);
      expect(api.memory['allergies'], isEmpty);

      await tester.tap(find.text('Yes, save it'));
      await _settle(tester);

      expect(api.memory['allergies'], ['Peanuts']);
      expect(find.text('Save this allergy or intolerance?'), findsNothing);
      expect(find.text('Saved to memory: Vegetarian, Peanuts'), findsOneWidget);
    });

    testWidgets(
      'keeps an unanswered prompt, and does not repeat a declined one',
      (tester) async {
        final api = _FakeApi()
          ..replyMemory = {
            'saved': <Object>[],
            'needsConfirmation': [_peanuts],
          };
        final controller = await openChat(tester, api);
        await controller.sendMessage('I am allergic to peanuts');
        api.replyMemory = null;
        await controller.sendMessage('What about lunch?');
        await _settle(tester);
        expect(find.text('Save this allergy or intolerance?'), findsOneWidget);

        await tester.tap(find.text('Not now'));
        await _settle(tester);
        api.replyMemory = {
          'saved': <Object>[],
          'needsConfirmation': [_peanuts],
        };
        await controller.sendMessage('Remember, peanuts are out');
        await _settle(tester);

        expect(controller.sessionComplete, isTrue);
        expect(find.text('Save this allergy or intolerance?'), findsNothing);
        expect(api.memory['allergies'], isEmpty);
      },
    );

    testWidgets('can still be answered once the session is complete', (
      tester,
    ) async {
      final api = _FakeApi()
        ..turn = 2
        ..replyMemory = {
          'needsConfirmation': [_peanuts],
        };
      final controller = await openChat(tester, api);
      await controller.sendMessage('I am allergic to peanuts');
      await _settle(tester);

      expect(controller.sessionComplete, isTrue);
      await tester.ensureVisible(find.text('Yes, save it'));
      await tester.tap(find.text('Yes, save it'));
      await _settle(tester);
      expect(api.memory['allergies'], ['Peanuts']);
    });

    testWidgets('says so when saving fails, and lets the user retry', (
      tester,
    ) async {
      final api = _FakeApi()
        ..entryStatus = 409
        ..replyMemory = {
          'needsConfirmation': [_peanuts],
        };
      final controller = await openChat(tester, api);
      await controller.sendMessage('I am allergic to peanuts');
      await controller.confirmAllergy();
      await _settle(tester);
      expect(find.textContaining('allergy list is full'), findsOneWidget);

      api.entryStatus = null;
      await tester.tap(find.text('Yes, save it'));
      await _settle(tester);
      expect(api.memory['allergies'], ['Peanuts']);
      expect(find.textContaining('allergy list is full'), findsNothing);
    });

    test('a save that finishes after the chat closes does not crash', () async {
      final api = _FakeApi()
        ..holdEntry = Completer<void>()
        ..replyMemory = {
          'needsConfirmation': [_peanuts],
        };
      final controller = NutritionistController(apiClient: api.client);
      await controller.startSession();
      await controller.sendMessage('I am allergic to peanuts');
      final saving = controller.confirmAllergy();
      controller.dispose();
      api.holdEntry!.complete();
      await saving;
      expect(api.memory['allergies'], ['Peanuts']);
    });

    test('replies parse without memory, and with parts it does not know', () {
      ChatReply parse(Object? memory) => ChatReply.fromJson({
        'sessionId': 's1',
        'reply': {
          'role': 'assistant',
          'content': 'Hi',
          'createdAt': '2026-12-26T08:00:00.000Z',
        },
        'suggestedFollowUps': <String>[],
        'memory': ?memory,
        'usage': {
          'turnNumber': 1,
          'maxTurns': 15,
          'sessionsUsedToday': 1,
          'maxSessionsPerDay': 5,
        },
      });

      expect(parse(null).memory.saved, isEmpty);
      expect(parse('unexpected').memory.needsConfirmation, isEmpty);
      final partial = parse({
        'saved': [
          {'category': 'future_kind', 'value': 'x'},
          _vegetarian,
        ],
      });
      expect(partial.memory.saved.single.value, 'Vegetarian');
    });
  });

  group('memory screen', () {
    testWidgets('adds and removes entries', (tester) async {
      final api = _FakeApi();
      api.memory['allergies'] = ['Peanuts'];
      await openMemory(tester, api);

      await tester.tap(find.byKey(const ValueKey('memory-add-allergy')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '  Sesame ');
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(api.memory['allergies'], ['Peanuts', 'Sesame']);
      expect(find.text('Sesame'), findsOneWidget);

      // Added elsewhere while this screen was open. Removing must not lose it.
      api.memory['allergies'] = ['Peanuts', 'Sesame', 'Prawns'];
      await tester.tap(find.byTooltip('Remove Peanuts'));
      await _settle(tester);
      expect(api.memory['allergies'], ['Sesame', 'Prawns']);
      expect(find.text('Peanuts'), findsNothing);
      expect(find.text('Prawns'), findsOneWidget);
    });

    testWidgets('turns memory off, and deletes everything once confirmed', (
      tester,
    ) async {
      final api = _FakeApi();
      api.memory['allergies'] = ['Peanuts'];
      await openMemory(tester, api);

      await tester.tap(find.byType(Switch));
      await _settle(tester);
      expect(api.memory['enabled'], isFalse);
      expect(find.textContaining('Off. Nothing is saved'), findsOneWidget);

      await tester.scrollUntilVisible(
        find.text('Delete everything'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(find.text('Delete everything'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(api.memory['allergies'], ['Peanuts']);

      await tester.tap(find.text('Delete everything'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Yes, delete'));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump(const Duration(seconds: 4));
      await tester.pumpAndSettle();
      expect(api.memory['allergies'], isEmpty);
      expect(api.memory['enabled'], isFalse);
      expect(find.text('Delete everything'), findsNothing);
    });

    testWidgets('offers a retry when loading fails', (tester) async {
      final api = _FakeApi()..failMemory = true;
      await openMemory(tester, api);
      expect(find.text('Could not load your saved details.'), findsOneWidget);

      api.failMemory = false;
      await tester.tap(find.text('Try again'));
      await _settle(tester);
      expect(find.text('Use memory in chats'), findsOneWidget);
    });

    testWidgets('fits a small phone with large text', (tester) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 1.6;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);

      final api = _FakeApi()
        ..replyMemory = {
          'saved': [
            {'category': 'disliked_food', 'value': 'Bitter gourd ' * 9},
          ],
          'needsConfirmation': [_peanuts],
        };
      api.memory['dislikedFoods'] = ['Bitter gourd ' * 9];
      await openMemory(tester, api);
      expect(tester.takeException(), isNull);

      final controller = await openChat(tester, api);
      await controller.sendMessage('I am allergic to peanuts');
      await _settle(tester);
      expect(tester.takeException(), isNull);
      expect(find.text('Yes, save it'), findsOneWidget);
    });
  });

  testWidgets('profile screen opens memory', (tester) async {
    var opened = false;
    await tester.pumpWidget(
      MaterialApp(
        theme: LogMyPlateTheme.light(),
        home: ProfileScreen(
          themeMode: ThemeMode.light,
          session: null,
          onThemeChanged: (_) {},
          onSetTarget: () {},
          onOpenAccount: () {},
          onOpenNutritionMemory: () => opened = true,
          onDeleteAccount: () async => false,
          onSignOut: () async {},
        ),
      ),
    );
    final row = find.text('What your nutritionist remembers');
    await tester.scrollUntilVisible(row, 150);
    await tester.tap(row);
    expect(opened, isTrue);
  });
}

/// The typing indicator and notices animate, so pumpAndSettle can hang.
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 6; i += 1) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}
