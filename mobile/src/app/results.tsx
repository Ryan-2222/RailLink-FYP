import { useLayoutEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useNavigation, useRouter, useLocalSearchParams } from 'expo-router'
import { HoldBanner } from '@/components/HoldWatcher'
import { Alert, Button, Card, Loading } from '@/components/ui'
import { useSession } from '@/lib/auth'
import {
  DEFAULT_JOURNEY_FILTERS,
  DIRECT_TRAINS_ONLY,
  JOURNEY_CHECKBOXES,
  JOURNEY_FILTERS,
  JOURNEY_SORTS,
  LEAVING_AFTER,
  bookHref,
  journeyFiltersActive,
  journeyListEmpty,
  listJourneySections,
  offerId,
  type JourneyListFilters,
  type JourneyOffer,
  type JourneySection,
} from '@/lib/journeys'
import { api, errorMessage } from '@/lib/api'
import { one } from '@/lib/params'
import { partySize } from '@/lib/party'
import { useFavourites, useSearch, useStations } from '@/lib/queries'
import { keys, queryClient } from '@/lib/queryClient'
import { favouriteKey } from '@/lib/userData'
import { addDays, durationMinutes, formatDuration, formatLongDate, formatMoney, hhmm, nowLocalStamp, todayIso } from '@/lib/rail'
import { stationLabel } from '@/lib/stations'
import { colors, space } from '@/lib/theme'

export default function ResultsScreen() {
  const params = useLocalSearchParams<{ from?: string; to?: string; date?: string; passengers?: string; train?: string }>()
  const from = one(params.from)
  const to = one(params.to)
  const date = one(params.date) || todayIso()
  const rawPassengers = one(params.passengers)
  const passengers = partySize(rawPassengers)
  const zeroPassengers = rawPassengers === '0'
  const train = one(params.train)
  const stations = useStations()
  const results = useSearch(zeroPassengers ? '' : from, zeroPassengers ? '' : to, date, passengers)
  const session = useSession()
  const router = useRouter()
  const navigation = useNavigation()
  const [filters, setFilters] = useState<JourneyListFilters>(DEFAULT_JOURNEY_FILTERS)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const name = (code: string) => stationLabel(stations.data?.find((station) => station.code === code)?.name ?? code)

  const title = `${name(from)} to ${name(to)}`
  useLayoutEffect(() => {
    navigation.setOptions({ title })
  }, [navigation, title])

  const setDate = (next: string) => {
    router.setParams({ date: next })
  }

  const offers = results.data ?? []
  const now = nowLocalStamp()
  const groups = listJourneySections(offers, filters, now)
  const shown = groups.reduce((count, group) => count + group.offers.length, 0)
  const hidden = offers.length - shown
  const filterEmpty = shown === 0 && offers.length > 0 ? journeyListEmpty(filters) : null

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <HoldBanner />
      <Text style={styles.date}>{formatLongDate(date)}</Text>
      {passengers ? <Text style={styles.summary}>{passengers} {passengers === 1 ? 'passenger' : 'passengers'}</Text> : null}
      <View style={styles.row}>
        <Button label="Previous day" tone="secondary" disabled={date <= todayIso()} onPress={() => setDate(addDays(date, -1))} />
        <Button label="Next day" tone="secondary" onPress={() => setDate(addDays(date, 1))} />
      </View>
      {zeroPassengers ? (
        <Alert>Choose at least 1 passenger.</Alert>
      ) : results.isPending ? (
        <Loading label="Searching trains" />
      ) : results.isError ? (
        <Alert title="Search failed">{errorMessage(results.error)}</Alert>
      ) : offers.length === 0 ? (
        <Alert tone="warning" title="No trains on this date">
          Try another day, or check that the train calls at both stations.
        </Alert>
      ) : (
        <>
          <Button
            label={journeyFiltersActive(filters) ? 'Sort and filter (on)' : 'Sort and filter'}
            tone="secondary"
            onPress={() => setFiltersOpen(true)}
          />
          <Text style={styles.summary}>
            {shown} {shown === 1 ? 'journey' : 'journeys'} found
            {hidden > 0 ? ` · ${hidden} hidden by filters` : ''}
          </Text>
          {filterEmpty ? (
            <>
              <Alert tone="warning" title={filterEmpty.title}>
                {filterEmpty.body}
              </Alert>
              <Button label="Clear filters" tone="secondary" onPress={() => setFilters(DEFAULT_JOURNEY_FILTERS)} />
            </>
          ) : (
            groups.map((group) => (
              <JourneySectionList
                key={group.id}
                group={group}
                onBook={(offer) => {
                  const next = bookHref(offer, passengers)
                  if (!session) router.push({ pathname: '/login', params: { next } })
                  else router.push(next)
                }}
                from={from}
                to={to}
                train={train}
              />
            ))
          )}
          <FilterSheet visible={filtersOpen} filters={filters} onChange={setFilters} onClose={() => setFiltersOpen(false)} />
        </>
      )}
    </ScrollView>
  )
}

function FilterSheet({
  visible,
  filters,
  onChange,
  onClose,
}: {
  visible: boolean
  filters: JourneyListFilters
  onChange: (filters: JourneyListFilters) => void
  onClose: () => void
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.sheetWrap}>
        <Pressable accessibilityLabel="Close sort and filter" onPress={onClose} style={[StyleSheet.absoluteFill, styles.sheetBackdrop]} />
        <View style={styles.sheet}>
          <Text accessibilityRole="header" style={styles.sheetTitle}>
            Sort and filter
          </Text>
          <ScrollView style={styles.sheetScroll} contentContainerStyle={styles.sheetBody}>
            <View accessibilityRole="radiogroup" accessibilityLabel="Sort by" style={styles.optionGroup}>
              <Text style={styles.legend}>Sort by</Text>
              {JOURNEY_SORTS.map((option) => (
                <ChoiceRow
                  key={option.id}
                  role="radio"
                  label={option.label}
                  selected={filters.sort === option.id}
                  onPress={() => onChange({ ...filters, sort: option.id })}
                />
              ))}
            </View>
            <View accessibilityRole="radiogroup" accessibilityLabel="Show" style={styles.optionGroup}>
              <Text style={styles.legend}>Show</Text>
              {JOURNEY_FILTERS.map((option) => (
                <ChoiceRow
                  key={option.id}
                  role="radio"
                  label={option.label}
                  selected={filters.kind === option.id}
                  onPress={() => onChange({ ...filters, kind: option.id })}
                />
              ))}
            </View>
            <View style={styles.optionGroup}>
              <ChoiceRow
                role="checkbox"
                label={DIRECT_TRAINS_ONLY}
                selected={filters.kind === 'direct'}
                onPress={() => onChange({ ...filters, kind: filters.kind === 'direct' ? 'all' : 'direct' })}
              />
              {JOURNEY_CHECKBOXES.map((option) => (
                <ChoiceRow
                  key={option.id}
                  role="checkbox"
                  label={option.label}
                  selected={filters[option.id]}
                  onPress={() => onChange({ ...filters, [option.id]: !filters[option.id] })}
                />
              ))}
            </View>
            <View accessibilityRole="radiogroup" accessibilityLabel="Leaving after" style={styles.optionGroup}>
              <Text style={styles.legend}>Leaving after</Text>
              <View style={styles.timeChips}>
                {LEAVING_AFTER.map((option) => {
                  const selected = filters.after === option.value
                  return (
                    <Pressable
                      key={option.label}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      aria-checked={selected}
                      accessibilityLabel={option.label}
                      onPress={() => onChange({ ...filters, after: option.value })}
                      style={[styles.timeChip, selected && styles.timeChipOn]}
                    >
                      <Text style={[styles.timeChipText, selected && styles.timeChipTextOn]}>{option.label}</Text>
                    </Pressable>
                  )
                })}
              </View>
            </View>
          </ScrollView>
          <View style={styles.sheetActions}>
            <View style={styles.action}>
              <Button label="Reset" tone="secondary" onPress={() => onChange(DEFAULT_JOURNEY_FILTERS)} />
            </View>
            <View style={styles.action}>
              <Button label="Done" onPress={onClose} />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  )
}

function ChoiceRow({
  role,
  label,
  selected,
  onPress,
}: {
  role: 'radio' | 'checkbox'
  label: string
  selected: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      accessibilityLabel={label}
      onPress={onPress}
      style={styles.choice}
    >
      <View style={[styles.choiceMark, selected && styles.choiceMarkOn, role === 'radio' && styles.choiceRadio]}>
        {selected ? <View style={[styles.choiceDot, role === 'radio' && styles.choiceRadioDot]} /> : null}
      </View>
      <Text style={styles.choiceLabel}>{label}</Text>
    </Pressable>
  )
}

function JourneySectionList({
  group,
  onBook,
  from,
  to,
  train,
}: {
  group: JourneySection
  onBook: (offer: JourneyOffer) => void
  from: string
  to: string
  train: string
}) {
  const count = group.offers.length
  return (
    <View style={styles.group}>
      <View style={styles.sectionHead}>
        <View style={[styles.mark, { backgroundColor: group.id === 'direct' ? colors.brand700 : colors.warning }]} />
        <View style={styles.sectionCopy}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>
            {group.title}
          </Text>
          <Text style={styles.sectionDetail}>{group.detail}</Text>
        </View>
        <Text style={styles.sectionCount}>
          {count} {count === 1 ? 'journey' : 'journeys'}
        </Text>
      </View>
      {group.offers.map((offer) => (
        <JourneyCard
          key={offerId(offer)}
          offer={offer}
          onBook={() => onBook(offer)}
          from={from}
          to={to}
          highlighted={Boolean(train) && offer.legs.some((leg) => leg.train_code === train)}
        />
      ))}
    </View>
  )
}

function FavouriteControl({ code, from, to }: { code: string; from: string; to: string }) {
  const session = useSession()
  const router = useRouter()
  const favourites = useFavourites()
  const key = favouriteKey(code, from, to)
  const saved = favourites.data?.some((item) => item.key === key) ?? false
  const [busy, setBusy] = useState(false)
  const onPress = async () => {
    if (!session) {
      router.push('/login')
      return
    }
    setBusy(true)
    try {
      const next = await api.setFavourite({ trainCode: code, origin: from, destination: to }, !saved)
      queryClient.setQueryData(keys.favourites(session.userId), next)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: saved, disabled: busy }}
      accessibilityLabel={saved ? `Remove ${code} from favourites` : `Save ${code}`}
      disabled={busy}
      onPress={() => void onPress()}
      style={styles.save}
    >
      <Text style={[styles.saveText, saved && styles.saveTextOn]}>{saved ? 'Saved' : 'Save'}</Text>
    </Pressable>
  )
}

function JourneyCard({
  offer,
  onBook,
  from,
  to,
  highlighted,
}: {
  offer: JourneyOffer
  onBook: () => void
  from: string
  to: string
  highlighted: boolean
}) {
  const first = offer.legs[0]
  const transfer = offer.legs.length > 1
  const minutes = durationMinutes(offer.depart_at, offer.arrive_at)
  const departed = Boolean(offer.depart_at && offer.depart_at.slice(0, 16) <= nowLocalStamp())
  const remaining = Math.min(...offer.legs.map((leg) => leg.remaining_seats))
  const soldOut = remaining <= 0
  const few = remaining <= 5
  const codes = offer.legs.map((leg) => leg.train_code).join(' + ')
  const bookLabel = transfer
    ? `Book ${codes} at ${hhmm(offer.depart_at)}, change at ${stationLabel(offer.interchange)}`
    : `Book ${first.train_code} at ${hhmm(offer.depart_at)}`
  return (
    <Card style={highlighted ? styles.highlighted : undefined}>
      <View style={styles.titleRow}>
        {transfer ? <Text style={styles.badge}>1 change</Text> : null}
        <Text style={styles.code}>{codes}</Text>
        {transfer || !first ? null : <FavouriteControl code={first.train_code} from={from} to={to} />}
      </View>
      {transfer ? (
        <Text style={styles.change}>
          Change at {stationLabel(offer.interchange)}
          {offer.wait_minutes != null ? ` · wait ${offer.wait_minutes} min` : ''}
        </Text>
      ) : null}
      <View style={styles.times}>
        <View style={styles.timeCol}>
          <Text style={styles.time}>{hhmm(offer.depart_at)}</Text>
          <Text style={styles.place}>{stationLabel(offer.origin)}</Text>
        </View>
        <Text style={styles.duration}>{formatDuration(minutes)}</Text>
        <View style={styles.timeCol}>
          <Text style={[styles.time, styles.right]}>{hhmm(offer.arrive_at)}</Text>
          <Text style={[styles.place, styles.right]}>{stationLabel(offer.destination)}</Text>
        </View>
      </View>
      {transfer
        ? offer.legs.map((leg) => (
            <Text key={`${leg.schedule_id}-${leg.board_station_id}`} style={styles.leg}>
              {leg.train_code} · {hhmm(leg.depart_at)} {stationLabel(leg.origin)} → {hhmm(leg.arrive_at)} {stationLabel(leg.destination)}
            </Text>
          ))
        : null}
      <View style={styles.row}>
        <View>
          <Text style={styles.fare}>{formatMoney(offer.fare)}</Text>
          <Text style={{ color: soldOut ? colors.danger : few ? colors.warning : colors.muted }}>
            {soldOut ? 'Sold out' : `${remaining} seats left`}
          </Text>
        </View>
        {departed || soldOut ? (
          <Text style={styles.closed}>{departed ? 'Departed' : 'Sold out'}</Text>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel={bookLabel} onPress={onBook} style={styles.book}>
            <Text style={styles.bookText}>Book</Text>
          </Pressable>
        )}
      </View>
    </Card>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  date: { fontSize: 18, fontWeight: '700', color: colors.text },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  summary: { color: colors.muted, fontSize: 14 },
  sheetWrap: { flex: 1, justifyContent: 'flex-end' },
  sheetBackdrop: { backgroundColor: 'rgba(15, 23, 42, 0.45)' },
  sheet: {
    height: '85%',
    backgroundColor: colors.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 16,
    paddingHorizontal: 16,
    gap: 12,
    overflow: 'hidden',
  },
  sheetTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  sheetScroll: { flexGrow: 1, flexShrink: 1, minHeight: 0 },
  sheetBody: { gap: 16, paddingBottom: 8 },
  optionGroup: { gap: 4 },
  legend: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  choice: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12 },
  choiceMark: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceRadio: { borderRadius: 11 },
  choiceMarkOn: { borderColor: colors.brand700, backgroundColor: colors.brand700 },
  choiceDot: { width: 10, height: 10, borderRadius: 2, backgroundColor: colors.white },
  choiceRadioDot: { borderRadius: 5 },
  choiceLabel: { color: colors.text, fontSize: 16, flex: 1 },
  timeChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  timeChip: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
    backgroundColor: colors.white,
  },
  timeChipOn: { backgroundColor: colors.brand700, borderColor: colors.brand700 },
  timeChipText: { color: colors.text, fontWeight: '600' },
  timeChipTextOn: { color: colors.white },
  sheetActions: { flexDirection: 'row', gap: 12, paddingBottom: 16 },
  action: { flex: 1 },
  group: { gap: 12 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: { width: 4, alignSelf: 'stretch', borderRadius: 4, minHeight: 36 },
  sectionCopy: { flex: 1, gap: 2 },
  sectionTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  sectionDetail: { color: colors.muted, fontSize: 13 },
  sectionCount: { color: colors.muted, fontWeight: '600' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  badge: { backgroundColor: colors.amberBg, color: '#78350f', fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  code: { fontSize: 18, fontWeight: '700', color: colors.brand800, flexShrink: 1 },
  save: { marginLeft: 'auto', minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  saveText: { color: colors.brand800, fontWeight: '700' },
  saveTextOn: { color: colors.warning },
  highlighted: { borderColor: colors.brand700, borderWidth: 2 },
  change: { color: '#78350f', fontWeight: '600' },
  times: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  timeCol: { flex: 1 },
  time: { fontSize: 20, fontWeight: '700', color: colors.text },
  right: { textAlign: 'right' },
  place: { color: colors.muted },
  duration: { color: colors.muted, fontWeight: '600' },
  leg: { color: colors.text },
  fare: { fontSize: 18, fontWeight: '700', color: colors.text },
  closed: { color: colors.muted, fontWeight: '700' },
  book: { minHeight: space.tap, minWidth: 88, borderRadius: 12, backgroundColor: colors.brand700, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  bookText: { color: colors.white, fontWeight: '700', fontSize: 16 },
})
