/// The screen the checkpoint is watched on.
///
/// Everything on it is read back out of the SDK rather than held in this
/// widget: the strings, the reading direction, the locales that can be switched
/// to, the root those strings came from, the version being shown and the
/// version waiting for the next launch. A demo that kept its own copy of any of
/// those could show the right thing while the SDK held the wrong one, which is
/// the failure this app exists to make visible.
///
/// IT USED TO KEEP TWO OF THEM. Until `Locapush.availableLocales` and `Locapush.source`
/// existed this widget was handed the BUNDLED manifest and read the locale list
/// off it -- so a locale published over the air stayed invisible until the next
/// binary -- and it INFERRED the origin of the strings by comparing
/// `Locapush.version` against that manifest's version, which cannot separate a tie
/// and is simply wrong when an app's own assets fail to load. Both gaps were
/// only visible from out here, which is what building the app against the SDK
/// was for; both are now answered by the SDK, and the manifest parameter is
/// gone rather than kept "just for the version line".
///
/// IT TAKES ITS [Locapush] RATHER THAN READING `Locapush.instance`. `main` passes the one
/// it initialised and the tests pass one built over fixture bytes, so every
/// path on this screen is drivable without a device, a socket or a singleton
/// that survives between tests.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

/// A demo name for the `{name}` placeholder in `home.greeting`.
const String _greetingName = 'Cem';
const int _cartCount = 3;

class LocapushExampleApp extends StatefulWidget {
  const LocapushExampleApp({required this.locapush, super.key});

  final Locapush locapush;

  @override
  State<LocapushExampleApp> createState() => _LocapushExampleAppState();
}

class _LocapushExampleAppState extends State<LocapushExampleApp> {
  LocapushRefreshResult? _lastRefresh;
  bool _refreshing = false;

  Future<void> _select(String localeCode) async {
    await widget.locapush.setLocaleCode(localeCode);
    if (mounted) setState(() {});
  }

  Future<void> _refresh() async {
    setState(() => _refreshing = true);
    final LocapushRefreshResult result = await widget.locapush.refresh();
    if (!mounted) return;
    setState(() {
      _refreshing = false;
      _lastRefresh = result;
    });
  }

  @override
  Widget build(BuildContext context) {
    final Locapush locapush = widget.locapush;
    return MaterialApp(
      title: 'locapush_flutter example',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: const Color(0xFF3B5BDB), useMaterial3: true),
      // NO `locale:` AND NO `flutter_localizations`, deliberately. Flutter's
      // own Localizations would be a SECOND source of reading direction, taken
      // from its built-in list of RTL languages -- and this app's whole claim
      // is that direction comes from the manifest the publisher wrote. With
      // both wired up, a bundle that declared a direction Flutter disagreed
      // with would lay the screen out Flutter's way and the demonstration
      // would be measuring the framework. A production app wants both; it then
      // has to decide which one wins, and that is a decision worth making
      // explicitly rather than inheriting from an example.
      home: Directionality(
        textDirection: locapush.textDirection,
        child: _HomeScreen(
          locapush: locapush,
          // Straight off the SDK, which reads them from the root that is
          // actually serving: a locale published over the air shows up here the
          // launch after it is downloaded, with no new binary.
          locales: locapush.availableLocales,
          lastRefresh: _lastRefresh,
          refreshing: _refreshing,
          onSelectLocale: _select,
          onRefresh: _refresh,
        ),
      ),
    );
  }
}

class _HomeScreen extends StatelessWidget {
  const _HomeScreen({
    required this.locapush,
    required this.locales,
    required this.lastRefresh,
    required this.refreshing,
    required this.onSelectLocale,
    required this.onRefresh,
  });

  final Locapush locapush;
  final List<LocapushLocaleOption> locales;
  final LocapushRefreshResult? lastRefresh;
  final bool refreshing;
  final Future<void> Function(String) onSelectLocale;
  final Future<void> Function() onRefresh;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(locapush.tr('home.title'), key: const Key('tr:home.title'))),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          _LocaleSwitcher(locales: locales, selected: locapush.localeCode, onSelect: onSelectLocale),
          const SizedBox(height: 16),
          _StringRow(name: 'home.subtitle', value: locapush.tr('home.subtitle')),
          _StringRow(
            name: 'home.greeting',
            value: locapush.tr('home.greeting', args: <String, Object?>{'name': _greetingName}),
            note: "args: {'name': '$_greetingName'}",
          ),
          _StringRow(name: 'home.direction', value: locapush.tr('home.direction')),
          _StringRow(
            name: 'cart.items',
            value: locapush.tr('cart.items', args: const <String, Object?>{'count': _cartCount}),
            // The same call as the row above. The published string decides that
            // this one is a plural, and each locale brings its own forms.
            note: "ICU plural, args: {'count': $_cartCount}",
          ),
          _StringRow(
            name: 'example.absent',
            value: locapush.tr('example.absent'),
            // A key no bundle carries comes back as the key itself: ugly on
            // screen, but visible and greppable, which a blank box is not.
            note: 'no bundle carries this key, so tr returns the key',
          ),
          const SizedBox(height: 16),
          _BundleCard(
            locapush: locapush,
            lastRefresh: lastRefresh,
            refreshing: refreshing,
            onRefresh: onRefresh,
          ),
        ],
      ),
    );
  }
}

class _LocaleSwitcher extends StatelessWidget {
  const _LocaleSwitcher({required this.locales, required this.selected, required this.onSelect});

  final List<LocapushLocaleOption> locales;
  final String selected;
  final Future<void> Function(String) onSelect;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 8,
      children: <Widget>[
        for (final LocapushLocaleOption locale in locales)
          ChoiceChip(
            key: Key('locale:${locale.code}'),
            // EACH ENTRY IN ITS OWN DIRECTION, not the app's current one. The
            // chip label here is a bare ASCII code and looks the same either
            // way; a shipping picker shows the language's own name, and that
            // one is laid out wrongly the moment the list and the direction
            // come from different places. They cannot here -- `dir` rides on
            // the same manifest entry as the code -- which is the whole reason
            // `availableLocales` returns more than a list of strings.
            label: Directionality(
              textDirection: locale.textDirection,
              child: Text(
                locale.isSource ? '${locale.code} (source)' : locale.code,
                key: Key('locale-label:${locale.code}'),
              ),
            ),
            selected: locale.code == selected,
            // The future is deliberately not awaited here: `onSelected` is a
            // void callback, and the rebuild happens in the state's own
            // `setState` when the switch completes.
            onSelected: (bool _) => unawaited(onSelect(locale.code)),
          ),
      ],
    );
  }
}

class _StringRow extends StatelessWidget {
  const _StringRow({required this.name, required this.value, this.note});

  final String name;
  final String value;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final TextTheme text = Theme.of(context).textTheme;
    final String? note = this.note;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Text(name, style: text.labelSmall?.copyWith(fontFamily: 'monospace')),
          Text(value, key: Key('tr:$name'), style: text.bodyLarge),
          if (note != null) Text(note, style: text.labelSmall),
        ],
      ),
    );
  }
}

/// What the SDK currently believes, in the words the README uses for it.
class _BundleCard extends StatelessWidget {
  const _BundleCard({
    required this.locapush,
    required this.lastRefresh,
    required this.refreshing,
    required this.onRefresh,
  });

  final Locapush locapush;
  final LocapushRefreshResult? lastRefresh;
  final bool refreshing;
  final Future<void> Function() onRefresh;

  /// What is on screen and where it came from, REPORTED rather than inferred.
  ///
  /// This line used to compare `locapush.version` against the version in the
  /// binary's own manifest and print "the bundled assets or a cache at the same
  /// version" whenever they were equal -- a hedge, because two equal numbers
  /// cannot say which root answered. `Locapush.source` is the root the SDK actually
  /// loaded from, so there is one answer for a tie and, more importantly, the
  /// right answer in the case the arithmetic got wrong: an app whose own assets
  /// will not load is serving its cache at a LOWER version than its binary
  /// claims, and the comparison called that "the bundled assets".
  String get _showing => switch (locapush.source) {
    LocapushBundleSource.bundledAssets => 'showing v${locapush.version} from the bundled assets',
    LocapushBundleSource.cache => 'showing v${locapush.version} from the on-device cache',
    // Not "v0 from the bundled assets". Neither root loaded -- a fresh install
    // with no network and no generated assets -- so naming one would name a
    // root that served nothing, and every string above is its own key.
    LocapushBundleSource.none => 'no bundle loaded — every string above is its own key',
  };

  @override
  Widget build(BuildContext context) {
    final TextTheme text = Theme.of(context).textTheme;
    final LocapushRefreshResult? refresh = lastRefresh;
    final int? pending = locapush.pendingVersion;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text('Bundle', style: text.titleMedium),
            const SizedBox(height: 8),
            Text(_showing, key: const Key('bundle:version'), style: text.bodyMedium),
            Text(
              'locale ${locapush.localeCode} · chain ${locapush.resolvedChain.join(' → ')} · '
              '${locapush.textDirection.name}',
              key: const Key('bundle:locale'),
              style: text.bodyMedium,
            ),
            if (pending != null)
              Text(
                // The product's promise, said out loud: downloaded strings
                // appear on the NEXT LAUNCH. Swapping them in now would reflow
                // text under the user's finger.
                'v$pending downloaded — restart the app to see it',
                key: const Key('bundle:pending'),
                style: text.bodyMedium?.copyWith(fontWeight: FontWeight.bold),
              ),
            const SizedBox(height: 12),
            FilledButton(
              key: const Key('bundle:refresh'),
              onPressed: refreshing ? null : () => unawaited(onRefresh()),
              child: Text(locapush.tr('actions.refresh')),
            ),
            if (refresh != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  'last check: ${refresh.outcome.name}'
                  '${refresh.reason == null ? '' : ' — ${refresh.reason}'}',
                  key: const Key('bundle:outcome'),
                  style: text.labelSmall,
                ),
              ),
          ],
        ),
      ),
    );
  }
}
