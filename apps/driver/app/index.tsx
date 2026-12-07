import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Animated, AppState, FlatList, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme, useWindowDimensions, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { addDays, dayKey, distanceM, estimateDriveMin, miles, pathAhead, routeTotals } from '../src/lib/geo';
import { useRoadPath, useRoadRoute } from '../src/lib/directions';
import { showMessage } from '../src/lib/dialog';
import { contactCustomer, etaMessage } from '../src/lib/navigation';
import { optionsOf, SPEED } from '../src/lib/routing';
import { useLivePosition } from '../src/lib/location';
import { currentStop, dayRange, useDriverData } from '../src/lib/store';
import { useBottomInset } from '../src/lib/viewport';
import { isDone, type LatLng, type Route, type Stop } from '../src/lib/types';
import { Avatar, Button, IconButton } from '../src/ui/components';
import { Icon, type IconName } from '../src/ui/Icon';
import { AheadRow } from '../src/ui/TripParts';
import { FadeIn } from '../src/ui/FadeIn';
import { FloatingSurface } from '../src/ui/FloatingSurface';
import { NATIVE_CHROME } from '../src/ui/nativeChrome';
import { publishDaySheet, useDaySheetOnTop } from '../src/lib/sheetPortal';
import { FullWindowOverlay } from 'react-native-screens';
import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { openOverSchedule, takePendingScreen } from '../src/lib/scheduleNav';
import { RouteMap } from '../src/ui/RouteMap';
import { RowMenuHost } from '../src/ui/RowMenu';
import { StopMenu } from '../src/ui/StopMenu';
import { useLocks } from '../src/lib/locks';
import { takeWeekOptimized } from '../src/lib/weekPlan';
import type { MapStop } from '../src/ui/RouteMap.types';
import { color, font, radius, shadow, space, type } from '../src/ui/theme';

const GLASS = Platform.OS === 'ios' && isLiquidGlassAvailable();

const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export default function MyDay() {
  const router = useRouter();
  const { width: winW } = useWindowDimensions();
  // The day pages and the week strip are as wide as the sheet: on iPhone, Apple's sheet (measured),
  // which is inset from the screen's edges at its lower height.
  const [sheetW, setSheetW] = useState<number | null>(null);
  const width = NATIVE_CHROME && sheetW ? sheetW : winW;
  const { profile, routeFor, loading, error, refresh } = useDriverData();
  const pos = useLivePosition();
  // "Today" follows the clock, so an app left open overnight moves to the new day.
  const [today, setToday] = useState(() => new Date());
  const range = useMemo(() => dayRange(today), [today]);
  const days = useMemo(() => Array.from({ length: range.count }, (_, i) => addDays(range.start, i)), [range]);
  const [index, setIndex] = useState(range.todayIndex);
  const indexRef = useRef(index);
  indexRef.current = index;
  // One page per day; swipe sideways for the next or previous day. Each page is
  // exactly as tall as the pager, so its stops scroll inside it (browsers don't
  // stretch pages).
  const [pagerH, setPagerH] = useState(0);
  const listRef = useRef<FlatList<Date>>(null);
  // Only the driver's own swipe or tap changes the day. Scrolling the browser
  // does by itself (Safari restores the pager's old position after a reload,
  // layout can nudge it) is undone, so the app opens on today.
  const touched = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => listRef.current?.scrollToOffset({ offset: width * indexRef.current, animated: false }), 0);
    return () => clearTimeout(t);
  }, [width]);
  const daysRef = useRef(days);
  daysRef.current = days;

  // The week strip pages too: swiping it moves to the same weekday in the next
  // or previous week, and the day pages follow.
  const weeks = useMemo(() => Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7)), [days]);
  const week = Math.floor(index / 7);
  const stripRef = useRef<FlatList<Date[]>>(null);
  const stripTouched = useRef(false);
  const stripIdle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function goToWeek(w: number) {
    const i = Math.min(Math.max(w, 0), weeks.length - 1) * 7 + (indexRef.current % 7);
    if (i !== indexRef.current) goTo(i);
    else stripRef.current?.scrollToOffset({ offset: width * week, animated: true });
  }
  const goToWeekRef = useRef(goToWeek);
  goToWeekRef.current = goToWeek;
  // Keep the strip on the selected day's week, however the day changed.
  const stripPlaced = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => {
      stripRef.current?.scrollToOffset({ offset: width * week, animated: stripPlaced.current });
      stripPlaced.current = true;
    }, 0);
    return () => clearTimeout(t);
  }, [week, width]);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = (stripRef.current as unknown as { getScrollableNode?: () => HTMLElement | null })?.getScrollableNode?.();
    if (!node) return;
    return sideSwipe(node, () => { stripTouched.current = true; },
      (dir) => goToWeekRef.current(Math.floor(indexRef.current / 7) + dir));
  }, []);
  // Web has no momentum-end event: act once the strip has stopped scrolling.
  function onStripScroll(x: number) {
    clearTimeout(stripIdle.current);
    stripIdle.current = setTimeout(() => {
      const w = Math.round(x / width);
      const now = Math.floor(indexRef.current / 7);
      if (w === now) return;
      if (stripTouched.current) goToWeekRef.current(w);
      // Not the driver (Safari restoring an old position): back to the selected week.
      else stripRef.current?.scrollToOffset({ offset: width * now, animated: false });
      stripTouched.current = false;
    }, 120);
  }

  // Back on the app on a new day: select the new today.
  useEffect(() => {
    const check = () => {
      if (dayKey(new Date()) === dayKey(today)) return;
      const now = new Date();
      const at = dayRange(now).todayIndex;
      setToday(now);
      setIndex(at);
      refresh();
      touched.current = false;
      setTimeout(() => listRef.current?.scrollToOffset({ offset: width * at, animated: false }), 0);
    };
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') check(); });
    const timer = setInterval(check, 60_000);
    return () => { sub.remove(); clearInterval(timer); };
  }, [today, width, refresh]);
  const day = days[index];
  const dayK = dayKey(day);
  const isToday = dayK === dayKey(today);
  const route = routeFor(dayK);
  // Picking a day in the strip (or a week swipe) pages to it.
  function goTo(i: number) {
    touched.current = true;
    // Jumps of more than a day skip the animation: the pages in between aren't drawn.
    const near = Math.abs(i - indexRef.current) <= 1;
    setIndex(i);
    listRef.current?.scrollToIndex({ index: i, animated: near });
  }


  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  // Back on the Schedule: the pages line up with the selected day again (a screen shown over this one
  // can leave the pager or the strip scrolled somewhere else, which read as a jump to a past date).
  // After Optimize week, it's today that shows.
  const todayIndexRef = useRef(range.todayIndex);
  todayIndexRef.current = range.todayIndex;
  const realign = useCallback(() => {
    const i = takeWeekOptimized() ? todayIndexRef.current : indexRef.current;
    touched.current = false;
    setIndex(i);
    const t = setTimeout(() => {
      listRef.current?.scrollToOffset({ offset: width * i, animated: false });
      stripRef.current?.scrollToOffset({ offset: width * Math.floor(i / 7), animated: false });
    }, 0);
    return () => clearTimeout(t);
  }, [width]);
  useFocusEffect(realign);
  // iPhone: screens opened from the day sheet close back onto the sheet (a screen of its own), not this one.
  const realignRef = useRef(realign);
  realignRef.current = realign;
  const onSheetFocus = useCallback(() => { realignRef.current(); }, []);

  const bottomInset = useBottomInset();
  // The map fills the screen; the sheet rests a little below halfway and opens up to just under the avatar.
  const screenH = useWindowDimensions().height;
  const safeTop = useSafeAreaInsets().top;
  const openTop = safeTop + NAV_TOP + NAV_H + 10;
  // Web: the driver's own swipes on the day pager (so its scroll isn't undone), and one trackpad swipe = one day.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = (listRef.current as unknown as { getScrollableNode?: () => HTMLElement | null })?.getScrollableNode?.();
    if (!node) return;
    return sideSwipe(node, () => { touched.current = true; },
      (dir) => goToRef.current(Math.min(Math.max(indexRef.current + dir, 0), daysRef.current.length - 1)));
  }, []);
  // iPhone, today's trip: the sheet rests just tall enough for the next stop and the trip card under it, the
  // card as far from the sheet's bottom as from its sides. Measured: the header (Today, the day, the week strip)
  // and, in the day's page, the bottom of the card; kept once known so other days rest at the same height.
  const [headH, setHeadH] = useState(0);
  const [cardBottom, setCardBottom] = useState(0);
  // iPhone: the bottom of the next stop (from the top of the day's page) and the pinned trip card's height.
  const [stopBottom, setStopBottom] = useState(0);
  const [cardH, setCardH] = useState(0);
  const fitH = !NATIVE_CHROME || !headH ? 0
    // (8pt more between the next stop and the card, so the card doesn't crowd it.)
    : stopBottom && cardH ? 14 + headH + stopBottom + space[2] + cardH + space[4]
    : cardBottom ? 14 + headH + cardBottom + space[4] : 0;
  const restTop = fitH ? Math.round(Math.min(Math.max(screenH - fitH, openTop + 120), screenH * 0.75)) : Math.round(screenH * 0.47);
  const travel = Math.max(0, restTop - openTop);
  const [sheetOpen, setSheetOpen] = useState(false);
  // How far the sheet is below its open position (0: fully up, `travel`: resting).
  const sheetY = useRef(new Animated.Value(travel)).current;
  // Whether the day on screen is scrolled to its top (a pull down there lowers the sheet).
  const pageAtTop = useRef(true);
  useEffect(() => { pageAtTop.current = true; }, [index]);
  const selCurrent = currentStop(route);
  const selStops: MapStop[] = (route?.stops ?? []).map((st, i) => ({
    id: st.id, lat: st.lat, lng: st.lng, n: i + 1,
    state: isDone(st) ? 'done' : route?.status === 'active' && st.id === selCurrent?.id ? 'next' : 'upcoming',
  }));
  // The selected day's trip info (what's left of it): drive time, miles, stops, in a ribbon under the week strip.
  const { stats, line: dayLine } = useDayStats(route, isToday ? pos : null);

  // Today's trip: the stop the driver is on, its step, and the drive to it (before starting). The next stop's
  // card shows the drive; the floating trip card starts it.
  const todayR = routeFor(dayKey(today));
  const todayCurrent = todayR && todayR.status !== 'completed' ? currentStop(todayR) : undefined;
  const todayPhase = !todayCurrent ? null : todayCurrent.status === 'en_route' ? 'onroute' : todayCurrent.status === 'arrived' ? 'arrived' : 'next';
  const todayLeg = useRoadRoute(todayPhase === 'next' ? pos : null, todayPhase === 'next' && todayCurrent ? todayCurrent : null, todayR ? optionsOf(todayR) : {});
  const todayLegM = todayLeg ? todayLeg.distanceM : pos && todayCurrent ? distanceM(pos, todayCurrent) : null;
  const todayLegMin = todayLeg ? Math.max(1, Math.round(todayLeg.durationS / 60)) : todayLegM != null ? estimateDriveMin(todayLegM) : null;

  // Start driving: first the Share ETA sheet (who and where, the drive, Share ETA); Start trip there starts the drive.
  const startDriving = (stop: Stop, leg: { min: number | null; meters: number | null }) => router.push({
    pathname: '/share-eta',
    params: { id: stop.id, ...(leg.min != null ? { min: String(leg.min) } : {}), ...(leg.meters != null ? { m: String(Math.round(leg.meters)) } : {}) },
  });

  // Optimize schedule, floating at the bottom of the pulled-up sheet (hidden while it rests): the week's optimize options.
  // In Apple's sheet it sits just clear of the home indicator.
  // iPhone, with the sheet resting: the week strip and day pages don't scroll sideways themselves, so an upward
  // drag anywhere reaches Apple's sheet and raises it to full height, as in Apple's apps. A sideways swipe still
  // moves a day (on the list) or a week (on the strip), handled here.
  const nativeRest = NATIVE_CHROME && !sheetOpen;
  const nativeRestRef = useRef(nativeRest);
  nativeRestRef.current = nativeRest;
  const daySwipe = useSideSwipe(nativeRestRef, (dir) => goToRef.current(Math.min(Math.max(indexRef.current + dir, 0), daysRef.current.length - 1)));
  const weekSwipe = useSideSwipe(nativeRestRef, (dir) => goToWeekRef.current(Math.floor(indexRef.current / 7) + dir));
  // The trip card, hovering over the bottom of the sheet (the stops scroll under it): the day's trip info on one
  // line and, today, Start driving across its width (Open trip once the drive is under way).
  const tripStop = isToday ? todayCurrent : undefined;
  // Its corners follow the sheet's, set in by the card's 12pt margin so the curves run side by side. iPhone:
  // Apple's sheet's bottom corners follow the screen's (about 62pt on the newest, known by the status bar's
  // height), the sheet itself 8pt in from the screen's edges while it rests. Web: the drawn sheet's corners.
  const screenCorner = safeTop >= 62 ? 62 : safeTop >= 59 ? 55 : safeTop >= 47 ? 47 : safeTop >= 44 ? 39 : 0;
  const cardRadius = NATIVE_CHROME && screenCorner ? Math.max(radius.lg, screenCorner - (sheetOpen ? 0 : 8) - space[3]) : radius.lg;
  const tripAction = tripStop && todayPhase === 'next' ? { label: 'Start driving', onPress: () => startDriving(tripStop, { min: todayLegMin, meters: todayLegM }) }
    : tripStop ? { label: 'Open trip', onPress: () => openOverSchedule(router, '/trip') } : null;
  // With the sheet down, today's card is part of the list (under the next stop, on a light gray fill: DayPanel);
  // pulled up (or on a day without a drive), it floats over the bottom.
  // iPhone, today: the card is drawn above Apple's sheet, fixed to the screen (16pt in from its edges, its corners
  // following the screen's), so it never moves as the sheet does: only its fill changes, gray resting (the sheet
  // fitted so it sits right under the next stop), white once pulled up. The stops slide up from under it.
  const pinned = NATIVE_CHROME && !!tripStop;
  const cardInList = !NATIVE_CHROME && !sheetOpen && !!tripStop;
  const optimize = (stats || tripStop) && !cardInList && !pinned ? (
    <TripCard stats={stats} bottom={NATIVE_CHROME ? space[3] : space[3] + bottomInset} radius={cardRadius} action={tripAction} />
  ) : null;
  const sheetOnTop = useDaySheetOnTop();
  const pinnedCard = pinned ? (
    <PinnedTripCard stats={stats} radius={screenCorner ? Math.max(radius.lg, screenCorner - space[4]) : radius.lg}
      action={tripAction} onHeight={(h) => { if (Math.abs(h - cardH) > 1) setCardH(h); }} />
  ) : null;
  // Today's route can be optimized (two or more stops still to order): the header's Optimize opens Optimize route.
  const todayRoute = isToday ? route : undefined;
  const optimizeToday = !!todayRoute && todayRoute.status !== 'completed'
    && todayRoute.stops.filter((s) => s.status === 'scheduled' || s.status === 'queued').length >= 2;
  const sheetBody = (
    <>
        {/* Today (as in Apple's Calendar) goes back to the current day; the day and date in the middle; + adds a stop. */}
        <View onLayout={(e) => { const h = Math.round(e.nativeEvent.layout.height); if (h && h !== headH) setHeadH(h); }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2], paddingHorizontal: space[3], paddingTop: space[1] }}>
          <IconButton icon="calendar" label="Go to today" size="compact" onPress={() => goTo(range.todayIndex)} />
          {/* The day, and under it Optimize (as Apple Maps' "Time and Options"): always in view. Today, with stops
              to reorder, it optimizes the route; otherwise the week. The date shows in the week strip. */}
          <View style={{ flex: 1, alignItems: 'center' }}>
            <Text style={[type.title, { fontSize: 17, lineHeight: 22 }]} accessibilityRole="header" numberOfLines={1}
              accessibilityLabel={`${day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}${isToday ? ', today' : ''}`}>{day.toLocaleDateString('en-US', { weekday: 'long' })}</Text>
            <Pressable onPress={() => router.push(optimizeToday ? '/optimize-route' : '/week-options')} accessibilityRole="button" hitSlop={6}
              style={({ pressed }) => [styles.optimizePill, pressed && { opacity: 0.7 }]}>
              <Text style={{ fontFamily: font.medium, fontSize: 13, color: color.actionInk }}>{optimizeToday ? 'Optimize route' : 'Optimize schedule'}</Text>
            </Pressable>
          </View>
          <IconButton icon="plus" label="Add stop" size="compact" onPress={() => router.push('/new-stop')} />
        </View>

        {/* Week strip, Sunday to Saturday; swipe for the next or previous week. */}
        <View {...weekSwipe}>
          <FlatList
            ref={stripRef}
            scrollEnabled={!nativeRest}
            data={weeks}
            horizontal
            pagingEnabled
            initialScrollIndex={week}
            initialNumToRender={weeks.length}
            getItemLayout={(_, w) => ({ length: width, offset: width * w, index: w })}
            showsHorizontalScrollIndicator={false}
            keyExtractor={(w) => dayKey(w[0])}
            extraData={{ index, routeFor, today }}
            onScroll={Platform.OS === 'web' ? (e) => onStripScroll(e.nativeEvent.contentOffset.x) : undefined}
            onMomentumScrollEnd={(e) => goToWeek(Math.round(e.nativeEvent.contentOffset.x / width))}
            scrollEventThrottle={32}
            renderItem={({ item: wk, index: w }) => (
              <View style={{ width, flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space[3], paddingTop: space[4], paddingBottom: 14 }}>
                {wk.map((d, j) => {
                  const i = w * 7 + j;
                  const sel = i === index;
                  const has = (routeFor(dayKey(d))?.stops.length ?? 0) > 0;
                  const past = dayKey(d) < dayKey(today);
                  const isTodayCell = dayKey(d) === dayKey(today);
                  return (
                    <Pressable key={i} onPress={() => goTo(i)} accessibilityRole="tab" accessibilityState={{ selected: sel }}
                      accessibilityLabel={`${d.toDateString()}${isTodayCell ? ', today' : ''}`} style={{ alignItems: 'center', gap: 2, minWidth: 40 }}>
                      <Text style={[type.label, past && { color: color.controlBorder }]}>{DOW[d.getDay()]}</Text>
                      <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: sel ? (past ? color.inkMuted : color.action) : isTodayCell ? color.brandTint : 'transparent' }}>
                        <Text style={[type.bodyStrong, { color: sel ? color.onAction : isTodayCell ? color.onTint : past ? color.controlBorder : color.ink }]}>{d.getDate()}</Text>
                      </View>
                      <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: has ? (past ? color.divider : color.inkMuted) : 'transparent' }} />
                    </Pressable>
                  );
                })}
              </View>
            )}
          />
        </View>
        {error ? <Text style={[type.caption, { color: color.danger, paddingHorizontal: space[4], paddingBottom: space[2] }]}>{error}</Text> : null}
        <View style={{ height: StyleSheet.hairlineWidth * 2, backgroundColor: color.divider }} />
        </View>

        {/* Day pages: swipe sideways for the next or previous day. One white sheet: heading and list. */}
        <View style={{ flex: 1, backgroundColor: SHEET_FILL }} {...daySwipe}>
          <FlatList
            ref={listRef}
            scrollEnabled={!nativeRest}
            data={days}
            horizontal
            pagingEnabled
            initialScrollIndex={range.todayIndex}
            // Every day is a real page, so the browser's snapping only ever lands on
            // a day. Only the day on screen and its neighbours draw their list.
            initialNumToRender={days.length}
            windowSize={days.length * 2}
            extraData={{ index, routeFor, loading, sheetOpen, stats, pos, todayLegMin, todayLegM, todayPhase }}
            onLayout={(e) => { const h = Math.round(e.nativeEvent.layout.height); if (h && h !== pagerH) setPagerH(h); }}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            showsHorizontalScrollIndicator={false}
            keyExtractor={(d) => dayKey(d)}
            onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
            onScroll={Platform.OS === 'web' ? (e) => {
              const i = Math.round(e.nativeEvent.contentOffset.x / width);
              if (!touched.current) {
                // Not the driver: put the pager back on the selected day.
                if (i !== index) listRef.current?.scrollToOffset({ offset: width * index, animated: false });
                return;
              }
              if (i !== index) setIndex(i);
            } : undefined}
            scrollEventThrottle={64}
            renderItem={({ item, index: i }) => {
              if (Math.abs(i - index) > 1) return <View style={{ width, height: pagerH || undefined }} />;
              const k = dayKey(item);
              const r = routeFor(k);
              const todayPage = k === dayKey(today);
              return (
                <View style={{ width, height: pagerH || undefined }}>
                  <DayPanel route={r} isToday={todayPage}
                    loading={loading} onOpenStop={(st) => openOverSchedule(router, `/stop/${st.id}`)} bottomPad={170 + bottomInset}
                    open={sheetOpen} onAtTop={i === index ? (v) => { pageAtTop.current = v; } : undefined}
                    leg={todayPage ? { min: todayLegMin, meters: todayLegM } : null}
                    card={todayPage && cardInList ? <TripCardBody stats={i === index ? stats : straightStats(r, null)} action={tripAction} inList /> : null}
                    onCardBottom={i === index ? (b) => { if (Math.abs(b - cardBottom) > 1) setCardBottom(b); } : undefined}
                    onStopBottom={i === index && todayPage ? (b) => { if (Math.abs(b - stopBottom) > 1) setStopBottom(b); } : undefined}
                    profile={profile} />
                </View>
              );
            }}
          />
        </View>
    </>
  );

  return (
    // Row menus (press and hold a stop) draw over the whole screen.
    <RowMenuHost>
    <View style={{ flex: 1, backgroundColor: color.mapGround }}>
      {/* The selected day's stops on a map that fills the screen, framed in the part above the resting sheet. */}
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        <RouteMap height={screenH} stops={selStops} driver={isToday ? pos : null} line={dayLine} inset={{ top: openTop, bottom: screenH - restTop }} />
      </View>

      {/* Over the map: the avatar (settings and account). */}
      <View pointerEvents="box-none" style={{ position: 'absolute', top: safeTop + NAV_TOP, left: space[4], zIndex: 3 }}>
        <Pressable onPress={() => openOverSchedule(router, '/settings')} accessibilityRole="button" accessibilityLabel="Settings and account" hitSlop={6}
          style={({ pressed }) => pressed && { opacity: 0.8 }}>
          <FloatingSurface style={{ width: NAV_H, height: NAV_H, borderRadius: NAV_H / 2, alignItems: 'center', justifyContent: 'center' }}>
            <Avatar name={profile?.name ?? 'Driver'} size={32} />
          </FloatingSurface>
        </Pressable>
      </View>

      {/* The day in a sheet over the map: Today, the day and Add stop, the week strip, and its stops.
          iPhone: Apple's own sheet (app/day-sheet.tsx); elsewhere the drawn one below. */}
      {NATIVE_CHROME ? (
        <NativeDaySheet height={screenH} top={openTop} rest={travel} body={sheetBody} overlay={optimize}
          onOpenChange={setSheetOpen} onWidth={setSheetW} onFocus={onSheetFocus} atTop={pageAtTop} />
      ) : (
        <>
          <DaySheet openTop={openTop} travel={travel} screenH={screenH} open={sheetOpen} onOpenChange={setSheetOpen} atTop={pageAtTop} offset={sheetY}>
            {sheetBody}
          </DaySheet>
          {optimize}
        </>
      )}
      {/* iPhone: today's trip card, above Apple's sheet in a window of its own, fixed to the screen. */}
      {NATIVE_CHROME && pinnedCard && sheetOnTop ? (
        <FullWindowOverlay>
          <View style={StyleSheet.absoluteFill} pointerEvents="box-none">{pinnedCard}</View>
        </FullWindowOverlay>
      ) : null}
    </View>
    </RowMenuHost>
  );
}

// Trackpad and mouse wheel on a pager: one sideways swipe moves exactly one
// page. The browser's own snapping re-snaps after every small trackpad
// movement, so on wide screens a swipe never reached the next page. Vertical
// scrolling is left alone so the stop list scrolls normally.
function sideSwipe(node: HTMLElement, onInput: () => void, step: (dir: 1 | -1) => void) {
  const events = ['touchstart', 'pointerdown', 'keydown'] as const;
  events.forEach((e) => node.addEventListener(e, onInput, { passive: true }));
  let sum = 0, locked = false, idle: ReturnType<typeof setTimeout> | undefined;
  const onWheel = (e: WheelEvent) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    onInput();
    clearTimeout(idle);
    idle = setTimeout(() => { sum = 0; locked = false; }, 250); // the gesture (and its momentum) has ended
    if (locked) return;
    sum += e.deltaX;
    if (Math.abs(sum) < 30) return;
    locked = true;
    step(sum > 0 ? 1 : -1);
  };
  node.addEventListener('wheel', onWheel, { passive: false });
  return () => {
    events.forEach((e) => node.removeEventListener(e, onInput));
    node.removeEventListener('wheel', onWheel);
    clearTimeout(idle);
  };
}

const TOOLBAR_H = 88;
// What the sheet's content paints behind itself: nothing on iPhone, where Apple's own sheet background (Liquid
// Glass on iOS 26) shows through; white on the drawn sheet elsewhere.
const SHEET_FILL = NATIVE_CHROME ? 'transparent' : color.surface;
// The avatar's bar over the map; pulled all the way up, the sheet stops just under it.
const NAV_TOP = 10;
const NAV_H = 44;

/** A day's trip info: drive time and miles for the stops left, and how many. */
interface DayStats { min: number; meters: number; stops: number; left: boolean }

/** Without road routes (offline, or a day not on screen): straight lines at the travel mode's usual speed. */
function straightStats(route: Route | undefined, start: LatLng | null, road?: { durationS: number; distanceM: number } | null): DayStats | null {
  const stops = route?.stops ?? [];
  const remaining = stops.filter((s) => !isDone(s));
  if (!remaining.length) return null;
  const options = route ? optionsOf(route) : {};
  const backHome = !!options.roundTrip && !!start;
  const straightM = routeTotals(remaining, start).meters + (backHome ? distanceM(remaining[remaining.length - 1], start!) : 0);
  const min = road ? Math.round(road.durationS / 60) : Math.round((straightM * 1.3) / SPEED[options.mode ?? 'drive'] / 60);
  return { min: Math.max(1, min), meters: road ? road.distanceM : straightM, stops: remaining.length, left: remaining.length < stops.length };
}

/** The day's trip info by road when the map service answers. Today it starts from the driver; other days from the first stop. */
function useDayStats(route: Route | undefined, start: LatLng | null): { stats: DayStats | null; line: LatLng[] | undefined } {
  const remaining = (route?.stops ?? []).filter((s) => !isDone(s));
  const options = route ? optionsOf(route) : {};
  const road = useRoadPath(start, remaining, options);
  // The route's line on the map: by road when known, else straight between the stops (back to the start on a round trip).
  const pts = [...(start ? [start] : []), ...remaining, ...(start && options.roundTrip && remaining.length ? [start] : [])];
  // (The road route is asked for again only every so often: what's already behind the driver is trimmed off.)
  const line = road ? (start ? [start, ...pathAhead(road.path, start)] : road.path) : pts.length >= 2 ? pts : undefined;
  return { stats: straightStats(route, start, road), line };
}

const fmtTripTime = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} hr${min % 60 ? ` ${min % 60} min` : ''}`);

/** The trip info's three items, each with a small blue icon: drive time, miles, stops. */
function TripInfo({ stats, size }: { stats: DayStats; size: number }) {
  const mi = miles(stats.meters);
  const items: { icon: IconName; text: string }[] = [
    { icon: 'clock', text: fmtTripTime(stats.min) },
    { icon: 'route', text: `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi` },
    { icon: 'pin', text: `${stats.stops} ${stats.left ? 'left' : stats.stops === 1 ? 'stop' : 'stops'}` },
  ];
  return (
    <>
      {items.map((it) => (
        <View key={it.icon} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name={it.icon} size={size} color={color.action} />
          <Text style={{ fontFamily: font.medium, fontSize: size, lineHeight: size + 6, color: color.ink }} maxFontSizeMultiplier={1.3}>{it.text}</Text>
        </View>
      ))}
    </>
  );
}

/** Room above the day's first stop. */
const TOP_ROOM = space[6];

/**
 * The trip card, floating over the bottom of the sheet: the day's trip info on one centred line (the drive time
 * a little larger, distance and stops after it in gray) and, today, the main action across its width.
 */
function TripCard({ stats, action, bottom, radius: r }: { stats: DayStats | null; action: TripAction | null; bottom: number; radius: number }) {
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: space[3], right: space[3], bottom }}>
      <TripCardBody stats={stats} action={action} radius={r} />
    </View>
  );
}

type TripAction = { label: string; onPress: () => void };

/**
 * iPhone, today: the trip card fixed to the screen above Apple's sheet (16pt in from its edges). As in Apple
 * Maps' directions card: the sheet's own frosted material with Apple's gray fill over it, no shadow, so it reads
 * as part of the sheet (the stops blur as they pass under it). The same down or pulled up; it never moves.
 */
function PinnedTripCard({ stats, action, radius: r, onHeight }: {
  stats: DayStats | null; action: TripAction | null; radius: number; onHeight: (h: number) => void;
}) {
  const dark = useColorScheme() === 'dark';
  const layer = { position: 'absolute' as const, top: 0, left: 0, right: 0, bottom: 0, borderRadius: r };
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: space[4], right: space[4], bottom: space[4] }}
      onLayout={(e) => onHeight(Math.round(e.nativeEvent.layout.height))}>
      {/* Light mode: a slight shadow, drawn outside the card only (so it doesn't show through the glass). */}
      {dark ? null : <View pointerEvents="none" style={[layer, { boxShadow: '0px 2px 10px rgba(0, 0, 0, 0.08)' }]} />}
      {/* Liquid Glass (regular): light mode with a white tint at 30%, dark mode untinted. Before iOS 26: Apple's
          materials (light: the thin one with the same white tint; dark: the standard one with Apple's gray fill). */}
      {GLASS ? (
        <GlassView glassEffectStyle="regular" tintColor={dark ? undefined : 'rgba(255, 255, 255, 0.3)'} style={[layer, { overflow: 'hidden' }]} />
      ) : (
        <BlurView tint={dark ? 'systemMaterial' : 'systemThinMaterialLight'} intensity={100} style={[layer, { overflow: 'hidden' }]}>
          <View style={{ flex: 1, backgroundColor: dark ? color.fill : 'rgba(255, 255, 255, 0.3)' }} />
        </BlurView>
      )}
      <TripCardBody stats={stats} action={action} radius={r} bare />
    </View>
  );
}

/** The trip card's content: the info line and the action. Floating: white with a shadow. In the list: a light gray fill. */
function TripCardBody({ stats, action, radius: r = 30, inList, bare }: { stats: DayStats | null; action: TripAction | null; radius?: number; inList?: boolean; bare?: boolean }) {
  const mi = stats ? miles(stats.meters) : 0;
  return (
    <View style={[styles.tripCard, { borderRadius: r }, inList ? styles.tripCardInList : bare ? null : shadow.float, bare && { backgroundColor: 'transparent' }]}>
      {stats ? (
        <Text accessibilityLabel={`${fmtTripTime(stats.min)} driving, ${mi.toFixed(1)} miles, ${stats.stops} ${stats.left ? 'stops left' : stats.stops === 1 ? 'stop' : 'stops'}`}
          style={{ textAlign: 'center' }} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          <Text style={{ fontFamily: font.semibold, fontSize: 20, lineHeight: 26, color: color.ink }}>{fmtTripTime(stats.min)}</Text>
          {/* Distance and stops in the text color (the dots between stay gray). */}
          <Text style={{ fontFamily: font.regular, fontSize: 16, color: color.ink }}>
            <Text style={{ color: color.inkMuted }}>{'  ·  '}</Text>{`${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`}
            <Text style={{ color: color.inkMuted }}>{'  ·  '}</Text>{`${stats.stops} ${stats.left ? 'left' : stats.stops === 1 ? 'stop' : 'stops'}`}
          </Text>
        </Text>
      ) : null}
      {action ? (bare ? (
        // Drawn by hand: Apple's SwiftUI button doesn't draw in the card's window of its own (above the sheet).
        <Pressable onPress={action.onPress} accessibilityRole="button" accessibilityLabel={action.label}
          style={({ pressed }) => [styles.pinnedBtn, pressed && { opacity: 0.85 }]}>
          <Icon name="navigate" size={18} color={color.onAction} />
          <Text style={{ fontFamily: font.bold, fontSize: 16, color: color.onAction }} numberOfLines={1}>{action.label}</Text>
        </Pressable>
      ) : <Button icon="navigate" label={action.label} onPress={action.onPress} />) : null}
    </View>
  );
}

/**
 * A day's page. Today, with the trip still to drive, the next stop leads (Start driving), then the
 * stops after it and the ones done; other days, the stops in order. The trip info is a ribbon at the
 * top: in line at first, then (pulled up) it stays put and floats over the stops as they scroll.
 */
function DayPanel({ route, isToday, onOpenStop, loading, bottomPad, open, onAtTop, leg, card, onCardBottom, onStopBottom, profile }: {
  route: Route | undefined; isToday: boolean; onOpenStop: (s: Stop) => void; loading: boolean;
  bottomPad: number;
  /** The sheet is raised: the list scrolls (resting, a drag moves the sheet instead). */
  open: boolean;
  /** The day on screen: told whether its list is at the top. */
  onAtTop?: (atTop: boolean) => void;
  /** Today: the drive to the next stop (minutes and meters, when known). */
  leg: { min: number | null; meters: number | null } | null;
  /** Today, with the sheet down: the trip card, in the list under the next stop. */
  card?: ReactNode;
  /** Where the card ends, from the top of the page (to fit the resting sheet to it). */
  onCardBottom?: (bottom: number) => void;
  /** Where the next stop ends, from the top of the page (to fit the resting sheet to it and the card). */
  onStopBottom?: (bottom: number) => void;
  profile: { name?: string | null; org_name?: string | null } | null | undefined;
}) {
  const locks = useLocks();
  const stops = route?.stops ?? [];
  const current = isToday && route?.status !== 'completed' ? currentStop(route) : undefined;
  const phase = !current ? null : current.status === 'en_route' ? 'onroute' : current.status === 'arrived' ? 'arrived' : 'next';
  const done = stops.filter(isDone);
  const upcoming = stops.filter((s) => !isDone(s) && s.id !== current?.id);
  const legM = leg?.meters ?? null;
  const legMin = leg?.min ?? null;
  // Lowered, the list goes back to its top.
  const scrollRef = useRef<ScrollView>(null);
  useEffect(() => { if (!open) { scrollRef.current?.scrollTo({ y: 0, animated: false }); onAtTop?.(true); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const call = current?.customer_phone ? () => contactCustomer('tel', current.customer_phone!) : undefined;
  const message = current ? () => (current.customer_phone
    ? contactCustomer('sms', current.customer_phone, etaMessage(current, profile?.name ?? undefined, profile?.org_name ?? undefined))
    : showMessage('No phone number', `There's no phone number for ${current.customer_name}.`)) : undefined;
  return (
    // Resting, the list doesn't scroll (an up-or-down drag moves the sheet). On the web that's done with
    // its overflow hidden: turning scrolling off there blocks sideways swipes (to the next day) too.
    <ScrollView ref={scrollRef} style={[{ flex: 1 }, open ? sheetTouch.listOpen : sheetTouch.listShut]} scrollEnabled={open || Platform.OS === 'web'}
      contentContainerStyle={{ paddingBottom: bottomPad }} showsVerticalScrollIndicator={false}
      scrollEventThrottle={16} onScroll={(e) => onAtTop?.(e.nativeEvent.contentOffset.y <= 0)}>
      {/* Room above the first stop (the trip info is in the card floating over the bottom). */}
      <View style={{ height: TOP_ROOM }} />
      {!stops.length ? (
        <View style={{ alignItems: 'center', paddingVertical: space[6], paddingHorizontal: space[6], gap: space[2] }}>
          <Icon name="route" size={28} color={color.inkMuted} />
          <Text style={[type.body, { fontSize: 15, lineHeight: 22, color: color.inkMuted, textAlign: 'center' }]}>
            {loading ? 'Loading…' : 'No stops this day. Tap + to add one.'}
          </Text>
        </View>
      ) : (
        // One white sheet, rows full width (no inset cards); small gray capital labels where a list needs one.
        <View>
          {/* Today: the stop the driver is on, in a container of its own, with Start driving (or Open trip). */}
          {current && phase ? (
            <>
              {/* No label: the next stop and the stops below read as one route, its line running from this dot
                  down through the stops' dots, unbroken. */}
              <View onLayout={(e) => { const l = e.nativeEvent.layout; onStopBottom?.(Math.round(TOP_ROOM + l.y + l.height)); }}
                style={[styles.group, { padding: space[4], paddingTop: 0, marginBottom: upcoming.length || card ? 0 : space[6], flexDirection: 'row', gap: space[3] }]}>
                <View style={{ width: 20, alignItems: 'center', marginBottom: -space[4] }} importantForAccessibility="no-hide-descendants">
                  <View style={[styles.nextDot, { marginTop: 4 }]} />
                  {upcoming.length || card ? <View style={[styles.routeLine, { flex: 1, marginTop: 4 }, card ? { marginBottom: space[2] } : null]} /> : null}
                </View>
                <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space[2] }}>
                  <View style={{ flex: 1 }}>
                    <Text style={[type.title, { fontSize: 20, lineHeight: 28 }]} accessibilityRole="header"
                      accessibilityLabel={`${phase === 'next' ? 'Next stop' : phase === 'onroute' ? 'On the way to' : 'At'} ${current.customer_name}`}>{current.customer_name}</Text>
                    <Text style={[type.body, { fontSize: 15, lineHeight: 22, color: color.inkMuted }]} numberOfLines={1}>
                      {current.address.split(',')[0]}{current.notes ? ` · ${current.notes}` : ''}
                    </Text>
                    {phase === 'next' && legMin != null && legM != null ? (
                      <Text style={[type.body, { marginTop: 6 }]}><Text style={type.bodyStrong}>{legMin} min</Text>
                        <Text style={{ color: color.inkMuted }}> · {miles(legM).toFixed(1)} mi</Text></Text>
                    ) : phase === 'next' ? (
                      // The drive there is from where the driver is: not known until the phone gives a location.
                      <Text style={[type.body, { marginTop: 6, color: color.inkMuted }]}>Drive time once your location is on</Text>
                    ) : null}
                  </View>
                  {call ? <IconButton icon="phone" label={`Call ${current.customer_name}`} onPress={call} /> : null}
                  {message ? <IconButton icon="message" label={`Message ${current.customer_name}`} onPress={message} /> : null}
                </View>
                </View>
              </View>
              {/* With the sheet down: the trip card, part of the list under the next stop. */}
              {card ? (
                <View onLayout={(e) => { const l = e.nativeEvent.layout; onCardBottom?.(Math.round(TOP_ROOM + l.y + l.height)); }}>{card}</View>
              ) : null}
            </>
          ) : null}
          {/* The stops (today: the ones after it) in one container, the route's line running through their dots.
              With the sheet down and the trip card in the list, only the next stop and the card show: the rest
              (and the stops done) appear once the sheet is pulled up. */}
          {(() => {
            const list = card ? [] : current ? upcoming : stops.filter((s) => !isDone(s) || !isToday);
            if (!list.length) return null;
            return (
              <>
                {current ? null : <Text style={styles.groupLabel}>{list.length} {list.length === 1 ? 'stop' : 'stops'}</Text>}
                <View accessibilityRole="list" style={[styles.group, { marginBottom: space[6] }]}>
                  {list.map((s, i) => (
                    <StopMenu key={s.id} stop={s} day={route!.day} locked={locks.has(s.id)} onPress={() => onOpenStop(s)} seeThrough={NATIVE_CHROME}>
                      <GroupedStopRow stop={s} first={i === 0} last={i === list.length - 1} joinTop={!!current && !card} locked={locks.has(s.id)} />
                    </StopMenu>
                  ))}
                </View>
              </>
            );
          })()}
          {/* Today: the stops done, in gray. */}
          {isToday && done.length && !card ? (
            <>
              <Text style={styles.groupLabel}>Done · {done.length}</Text>
              <View style={styles.group}>
                {done.map((s, i) => (
                  <Pressable key={s.id} onPress={() => onOpenStop(s)} accessibilityRole="button" accessibilityLabel={`${s.customer_name}, done`}
                    style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingLeft: space[4] }, pressed && { backgroundColor: color.surfaceMuted }]}>
                    <View style={{ width: 20, alignItems: 'center' }}><Icon name="check" size={18} color={color.inkMuted} /></View>
                    <View style={[styles.rowText, i === done.length - 1 && { borderBottomWidth: 0 }]}>
                      <Text style={{ fontFamily: font.semibold, fontSize: 17, lineHeight: 24, color: color.inkMuted }}>{s.customer_name}</Text>
                      <Text style={{ fontFamily: font.regular, fontSize: 14, lineHeight: 20, color: color.inkMuted }} numberOfLines={1}>{s.address.split(',')[0]}</Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
        </View>
      )}
    </ScrollView>
  );
}

/**
 * A stop in the grouped list: the route's line through its dot (from the row above, on to the row
 * below), name and address, and a hairline under it inset to the text, as in Apple's grouped lists.
 * Tapping and press and hold are StopMenu's (around it).
 */
function GroupedStopRow({ stop, first, last, locked, joinTop }: { stop: Stop; first: boolean; last: boolean; locked: boolean; joinTop?: boolean }) {
  return (
    <View accessibilityLabel={`${stop.customer_name}, ${stop.address}${locked ? ', locked in place' : ''}`}
      style={{ flexDirection: 'row', gap: space[3], paddingLeft: space[4], backgroundColor: SHEET_FILL }}>
      <View style={{ width: 20, alignItems: 'center' }}>
        {/* The line comes in from the row above (or, first, from the next stop), stops short of the marker,
            and goes on below it; rounded ends. */}
        <View style={[styles.routeLine, { height: (locked ? 14 : 16) - 4, marginBottom: 4 }, first && !joinTop && { backgroundColor: 'transparent' }]} />
        {locked
          ? <View style={{ height: 20, justifyContent: 'center' }}><Icon name="lock" size={18} color={color.action} strokeWidth={2} /></View>
          : <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 3, borderColor: color.action, backgroundColor: SHEET_FILL }} />}
        <View style={[styles.routeLine, { flex: 1, marginTop: 4 }, last && { backgroundColor: 'transparent' }]} />
      </View>
      <View style={[styles.rowText, { flexDirection: 'row', alignItems: 'center', gap: space[2] }, last && { borderBottomWidth: 0 }]}>
        <View style={{ flex: 1 }}>
          <Text selectable={false} style={{ fontFamily: font.semibold, fontSize: 17, lineHeight: 24, color: color.ink }} numberOfLines={1}>{stop.customer_name}</Text>
          <Text selectable={false} style={{ fontFamily: font.regular, fontSize: 14, lineHeight: 20, color: color.inkMuted }} numberOfLines={1}>
            {stop.address.split(',')[0]}{stop.notes ? ` · ${stop.notes}` : ''}
          </Text>
        </View>
        <View style={{ transform: [{ rotate: '180deg' }] }}><Icon name="back" size={14} color={color.controlBorder} strokeWidth={2.4} /></View>
      </View>
    </View>
  );
}

/**
 * The day's sheet over the map. It rests `travel` below `openTop` and opens up to
 * it (just under the avatar) when dragged up, flicked, or scrolled with a wheel;
 * dragging down when the day's list is at its top lowers it again. Sideways
 * drags are left to the day pager and week strip inside.
 */
function DaySheet({ openTop, travel, screenH, open, onOpenChange, atTop, offset, children }: {
  openTop: number; travel: number; screenH: number; open: boolean; onOpenChange: (open: boolean) => void;
  atTop: { current: boolean };
  /** Where the sheet is: its distance below `openTop` (0 fully up). */
  offset: Animated.Value;
  children: ReactNode;
}) {
  const travelRef = useRef(travel);
  travelRef.current = travel;
  const openRef = useRef(open);
  openRef.current = open;
  const change = useRef(onOpenChange);
  change.current = onOpenChange;
  const sheetRef = useRef<View>(null);
  // Starts where it should be, without sliding there (set before the first paint, not while drawing).
  useLayoutEffect(() => { offset.setValue(openRef.current ? 0 : travelRef.current); }, [offset]);
  // Driven from JavaScript (not the native driver), so a drag follows the finger on every platform.
  const snap = useCallback((toOpen: boolean) => {
    if (toOpen !== openRef.current) change.current(toOpen);
    openRef.current = toOpen;
    Animated.spring(offset, { toValue: toOpen ? 0 : travelRef.current, useNativeDriver: false, bounciness: 0, speed: 18 }).start();
  }, [offset]);
  useEffect(() => { snap(open); }, [open, travel, snap]);
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const start = useRef(0);
  const pan = useRef(PanResponder.create({
    // Up-and-down drags move the sheet: any, while it rests; once open, a pull down with the list at its top.
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dy) > 6 && Math.abs(g.dy) > Math.abs(g.dx) * 1.2
      && (!openRef.current || (g.dy > 0 && atTop.current)),
    onPanResponderGrant: () => { offset.stopAnimation((v) => { start.current = v; }); },
    onPanResponderMove: (_, g) => offset.setValue(Math.min(Math.max(start.current + g.dy, 0), travelRef.current)),
    onPanResponderRelease: (_, g) => {
      const at = start.current + g.dy;
      snapRef.current(g.vy < -0.3 || (g.vy <= 0.3 && at < travelRef.current / 2));
    },
    onPanResponderTerminate: (_, g) => snapRef.current(start.current + g.dy < travelRef.current / 2),
    onPanResponderTerminationRequest: () => false,
  })).current;
  // Web: a wheel or trackpad scroll over the sheet raises and lowers it too.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = sheetRef.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (!openRef.current && e.deltaY > 0) { e.preventDefault(); snapRef.current(true); }
      else if (openRef.current && e.deltaY < 0 && atTop.current) { e.preventDefault(); snapRef.current(false); }
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [atTop]);
  return (
    <Animated.View ref={sheetRef} {...pan.panHandlers}
      style={[sheetTouch.sheet, { top: openTop, height: screenH - openTop, transform: [{ translateY: offset }] }]}>
      {/* The shadow, on a layer of its own (the sheet clips its content). */}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.round, { backgroundColor: color.surface }, shadow.sheet]} />
      <View style={[{ flex: 1, backgroundColor: color.surface, overflow: 'hidden' }, styles.round]}>
        {/* The grabber (also a button for raising and lowering the sheet). */}
        <Pressable onPress={() => snap(!openRef.current)} accessibilityRole="button" accessibilityLabel={open ? 'Lower the list' : 'Raise the list'}
          style={{ height: 18, alignItems: 'center', justifyContent: 'flex-end' }}>
          <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: color.divider }} />
        </Pressable>
        {children}
      </View>
    </Animated.View>
  );
}

// Touch handling for the browser (web-only styles): the resting sheet takes its own drags; an open list scrolls natively.
const touchAction = (action: 'pan-x' | 'pan-x pan-y', overflowY?: 'hidden') => ({ touchAction: action, ...(overflowY ? { overflowY } : {}) }) as ViewStyle;
const sheetTouch = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0 },
  listOpen: touchAction('pan-x pan-y'),
  listShut: touchAction('pan-x', 'hidden'),
});

const styles = StyleSheet.create({
  round: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  // The route's line, from the next stop down to the stops after it.
  line: { flex: 1, width: 2, marginTop: 4, backgroundColor: color.divider },
  nextDot: { marginTop: 5, width: 20, height: 20, borderRadius: 10, backgroundColor: color.action, borderWidth: 4, borderColor: color.brandTint },
  // The floating trip card: white, rounded, its info over its action.
  pinnedBtn: { height: 56, borderRadius: 28, backgroundColor: color.action, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space[2] },
  tripCard: { gap: 14, padding: space[4], backgroundColor: color.surface },
  tripCardInList: { backgroundColor: color.fill, marginHorizontal: space[4] },
  // Apple's tertiary label gray: as light as a divider in light mode, still visible on the dark sheet.
  routeLine: { width: 2, borderRadius: 1, backgroundColor: color.controlBorder },
  // Apple's grouped lists: the label above a container, and the container, inset on the gray.
  groupLabel: { fontFamily: font.medium, fontSize: 13, lineHeight: 18, letterSpacing: 0.2, textTransform: 'uppercase', color: color.inkMuted, paddingHorizontal: space[4], paddingBottom: space[2] },
  group: { backgroundColor: SHEET_FILL, overflow: 'hidden' },
  optimizePill: { marginTop: space[1], height: 26, paddingHorizontal: 10, borderRadius: 13, backgroundColor: color.brandTint, justifyContent: 'center' },
  rowText: { flex: 1, paddingVertical: space[3], paddingRight: space[4], borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.divider },
});

/**
 * iPhone: hands the day sheet's content to app/day-sheet.tsx and presents it
 * (Apple's sheet) over the map; it draws nothing here.
 */
function NativeDaySheet({ height, top, rest, body, overlay, onOpenChange, onWidth, onFocus, atTop }: {
  height: number; top: number; rest: number; body: ReactNode; overlay: ReactNode;
  onOpenChange: (open: boolean) => void; onWidth: (width: number) => void; onFocus: () => void;
  atTop: { current: boolean };
}) {
  const router = useRouter();
  // The latest content on every render (the sheet screen redraws from it).
  useEffect(() => {
    publishDaySheet({ height, top, rest, body, overlay, onOpenChange, onWidth, onFocus, atTop });
  });
  // Whenever the Schedule itself is on screen, the sheet goes up over it, unless a full screen is waiting
  // to open (see openOverSchedule): then that opens, and the sheet comes back when the driver returns.
  useFocusEffect(useCallback(() => {
    const t = setTimeout(() => { router.push((takePendingScreen() ?? '/day-sheet') as never); }, 0);
    return () => clearTimeout(t);
  }, [router]));
  useEffect(() => () => publishDaySheet(null), []);
  return null;
}

/**
 * A sideways swipe (left: next, right: previous) while `on` is set, for pagers whose own scrolling is off.
 * Up-and-down drags are left alone.
 */
function useSideSwipe(on: { current: boolean }, step: (dir: 1 | -1) => void) {
  const stepRef = useRef(step);
  stepRef.current = step;
  return useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => on.current && Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) > 40 || Math.abs(g.vx) > 0.3) stepRef.current(g.dx < 0 ? 1 : -1);
    },
  })).current.panHandlers;
}
