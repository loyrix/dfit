import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:logmyplate_mobile/src/screens/paywall_screen.dart';
import 'package:logmyplate_mobile/src/services/revenuecat_subscription_service.dart';
import 'package:logmyplate_mobile/src/theme/logmyplate_theme.dart';

const _offering = PremiumOffering(
  identifier: 'default',
  plans: [
    PremiumPlan(
      kind: PremiumPlanKind.annual,
      productId: 'com.logmyplate.premium.annual',
      packageId: r'$rc_annual',
      price: '₹1,999',
      cadence: 'per year',
      valueCopy: 'Lowest effective monthly price',
    ),
  ],
);

const _platforms = TargetPlatformVariant({
  TargetPlatform.iOS,
  TargetPlatform.android,
});

void main() {
  Future<bool? Function()> openPaywall(
    WidgetTester tester, {
    PremiumOffering offering = _offering,
    required Future<bool> Function() onRestore,
    Future<PremiumOffering?> Function()? onRetry,
  }) async {
    bool? result;
    await tester.pumpWidget(
      MaterialApp(
        theme: LogMyPlateTheme.light(),
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              result = await showModalBottomSheet<bool>(
                context: context,
                isScrollControlled: true,
                builder: (_) => PremiumPaywallSheet(
                  offering: offering,
                  subscription: null,
                  onPurchase: (_) async => false,
                  onRestore: onRestore,
                  onRetryLoadOffering: onRetry,
                ),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await _settle(tester);
    return () => result;
  }

  Future<void> tapRestore(WidgetTester tester) async {
    await tester.ensureVisible(find.text('Restore purchase'));
    await tester.tap(find.text('Restore purchase'));
    await _settle(tester);
  }

  testWidgets('restoring an active purchase closes the paywall', (
    tester,
  ) async {
    var calls = 0;
    final result = await openPaywall(
      tester,
      onRestore: () async {
        calls += 1;
        return true;
      },
    );
    await tapRestore(tester);

    expect(calls, 1);
    expect(find.byType(PremiumPaywallSheet), findsNothing);
    expect(result(), isTrue);
  }, variant: _platforms);

  testWidgets('says when there is nothing to restore, and can be retried', (
    tester,
  ) async {
    var calls = 0;
    await openPaywall(
      tester,
      onRestore: () async {
        calls += 1;
        if (calls == 1) throw const RevenueCatSubscriptionException('Offline');
        return false;
      },
    );
    await tapRestore(tester);
    expect(find.text('Offline'), findsOneWidget);

    await tapRestore(tester);
    expect(calls, 2);
    expect(find.text('No active Premium purchase was found.'), findsOneWidget);
    expect(find.text('Restore purchase'), findsOneWidget);
  }, variant: _platforms);

  testWidgets('loading plans again does not start a restore', (tester) async {
    var restores = 0;
    await openPaywall(
      tester,
      offering: const PremiumOffering(identifier: 'default', plans: []),
      onRestore: () async {
        restores += 1;
        return false;
      },
      onRetry: () async => _offering,
    );
    final retry = find.text('Try again');
    await tester.ensureVisible(retry);
    await tester.tap(retry);
    await _settle(tester);

    expect(restores, 0);
    expect(find.text('Continue with Annual'), findsOneWidget);
    expect(find.text('No active Premium purchase was found.'), findsNothing);
  }, variant: _platforms);
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i += 1) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}
