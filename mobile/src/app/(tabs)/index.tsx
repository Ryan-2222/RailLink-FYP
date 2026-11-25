import { useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useRouter } from 'expo-router'
import { addDays, formatDate, todayIso, type Station } from '@/lib/rail'
import { shownTravelDate, travelDateDraft } from '@/lib/travelDate'
import { stationLabel } from '@/lib/stations'
import { HoldBanner } from '@/components/HoldWatcher'
import { Alert, Button, Card, Loading } from '@/components/ui'
import { errorMessage } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { useFavourites, useStations } from '@/lib/queries'
import { colors, space } from '@/lib/theme'

// The stored name is Hong Kong West Kowloon. Older labels, including
// Hong Kong West Kowloon Station, still find HKW.
const HKW_SEARCH =
  'XiJiuLong xijiulong xianggangxijiulong West Kowloon Hong Kong West Kowloon Station 西九龍 西九龙 香港西九龍 香港西九龙 西九'

export default function SearchScreen() {
  const stations = useStations()
  const session = useSession()
  const router = useRouter()
  const [origin, setOrigin] = useState('')
  const [destination, setDestination] = useState('')
  const [date, setDate] = useState(todayIso())
  const [passengers, setPassengers] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const list = stations.data ?? []

  useEffect(() => {
    if (!list.length) return
    setOrigin((current) => current || list[0]?.code || '')
    setDestination((current) => current || list[list.length - 1]?.code || '')
  }, [list])

  const submit = () => {
    if (!origin || !destination) return setError('Choose where you are leaving from and going to.')
    if (origin === destination) return setError('The two stations must be different.')
    setError(null)
    router.push({ pathname: '/results', params: { from: origin, to: destination, date, passengers: String(passengers) } })
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <HoldBanner />
      <Text style={styles.hello}>Where to today?</Text>
      <Text style={styles.sub}>High-speed rail across the Greater Bay Area</Text>
      <Card>
        {stations.isPending ? (
          <Loading label="Loading stations" />
        ) : stations.isError ? (
          <Alert title="Stations could not be loaded">{errorMessage(stations.error)}</Alert>
        ) : (
          <View style={styles.form}>
            <StationField label="From" code={origin} stations={list} onChange={setOrigin} />
            <Button
              label="Swap stations"
              tone="secondary"
              onPress={() => {
                setOrigin(destination)
                setDestination(origin)
              }}
            />
            <StationField label="To" code={destination} stations={list} onChange={setDestination} />
            <DateField value={date} onChange={setDate} />
            <View>
              <Text style={styles.stationLabel}>Passengers</Text>
              <View style={styles.counts}>
                {[1, 2, 3, 4, 5].map((count) => {
                  const selected = passengers === count
                  return (
                    <Pressable
                      key={count}
                      accessibilityRole="button"
                      accessibilityLabel={`${count} ${count === 1 ? 'passenger' : 'passengers'}`}
                      accessibilityState={{ selected }}
                      onPress={() => setPassengers(count)}
                      style={[styles.day, selected && styles.dayOn]}
                    >
                      <Text style={[styles.dayText, selected && styles.dayTextOn]}>{count}</Text>
                    </Pressable>
                  )
                })}
              </View>
            </View>
            {error ? <Alert>{error}</Alert> : null}
            <Button label="Search trains" onPress={submit} disabled={list.length === 0} />
          </View>
        )}
      </Card>
      {session ? <Favourites date={date} passengers={passengers} stations={list} /> : (
        <Button label="Sign in to book" tone="secondary" onPress={() => router.push('/login')} />
      )}
    </ScrollView>
  )
}

function Favourites({
  date,
  passengers,
  stations,
}: {
  date: string
  passengers: number
  stations: Station[]
}) {
  const favourites = useFavourites()
  const router = useRouter()
  if (!favourites.data?.length) return null
  const name = (code: string) => stationLabel(stations.find((station) => station.code === code)?.name ?? code)
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.section}>
        Favourite trains
      </Text>
      {favourites.data.map((favourite) => (
        <Pressable
          key={favourite.key}
          accessibilityRole="button"
          accessibilityLabel={`${favourite.trainCode}, ${name(favourite.origin)} to ${name(favourite.destination)}`}
          onPress={() =>
            router.push({
              pathname: '/results',
              params: {
                from: favourite.origin,
                to: favourite.destination,
                date,
                passengers: String(passengers),
                train: favourite.trainCode,
              },
            })
          }
          style={styles.favourite}
        >
          <Text style={styles.stationValue}>
            {favourite.trainCode} · {name(favourite.origin)} to {name(favourite.destination)}
          </Text>
        </Pressable>
      ))}
    </Card>
  )
}

function StationField({
  label,
  code,
  stations,
  onChange,
}: {
  label: string
  code: string
  stations: Station[]
  onChange: (code: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const selected = stations.find((station) => station.code === code)
  const shown = stations.filter((station) => {
    const aliases = station.code === 'HKW' ? HKW_SEARCH : ''
    const haystack = `${station.name} ${station.code} ${aliases}`.toLowerCase()
    return haystack.includes(query.trim().toLowerCase())
  })
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${selected ? `${stationLabel(selected.name)}, ${selected.code}` : 'not chosen'}`}
        onPress={() => {
          setQuery('')
          setOpen(true)
        }}
        style={styles.station}
      >
        <Text style={styles.stationLabel}>{label}</Text>
        <Text style={styles.stationValue}>{selected ? `${stationLabel(selected.name)} (${selected.code})` : 'Choose a station'}</Text>
      </Pressable>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={styles.modal}>
          <Text accessibilityRole="header" style={styles.modalTitle}>
            {label}
          </Text>
          <TextInput
            accessibilityLabel="Search stations"
            value={query}
            onChangeText={setQuery}
            placeholder="Search by name or code"
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.search}
          />
          <ScrollView>
            {shown.map((station) => (
              <Pressable
                key={station.id}
                accessibilityRole="button"
                accessibilityState={{ selected: station.code === code }}
                onPress={() => {
                  onChange(station.code)
                  setOpen(false)
                }}
                style={styles.row}
              >
                <Text style={styles.rowText}>
                  {stationLabel(station.name)} ({station.code})
                </Text>
              </Pressable>
            ))}
            {shown.length === 0 && <Text style={styles.empty}>No station matches that search.</Text>}
          </ScrollView>
          <Button label="Close" tone="secondary" onPress={() => setOpen(false)} />
        </View>
      </Modal>
    </View>
  )
}

function DateField({ value, onChange }: { value: string; onChange: (date: string) => void }) {
  const today = todayIso()
  const days = Array.from({ length: 7 }, (_, index) => addDays(today, index))
  // A chip or a finished YYYY-MM-DD clears the draft so the box shows that day.
  // An unfinished edit stays in the box and leaves the selected chip alone.
  const [draft, setDraft] = useState<string | null>(null)
  const shown = shownTravelDate(value, draft)
  return (
    <View>
      <Text style={styles.stationLabel}>Travel date</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.days}>
        {days.map((day, index) => {
          const selected = day === value
          const name = index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : formatDate(day)
          return (
            <Pressable
              key={day}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => {
                setDraft(null)
                onChange(day)
              }}
              style={[styles.day, selected && styles.dayOn]}
            >
              <Text style={[styles.dayText, selected && styles.dayTextOn]}>{name}</Text>
            </Pressable>
          )
        })}
      </ScrollView>
      <TextInput
        accessibilityLabel="Other date"
        value={shown}
        onChangeText={(text) => {
          const nextDraft = travelDateDraft(text)
          setDraft(nextDraft)
          if (nextDraft === null) onChange(text)
        }}
        placeholder="YYYY-MM-DD"
        autoCapitalize="none"
        style={styles.search}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  hello: { fontSize: 28, fontWeight: '700', color: colors.brand800 },
  sub: { color: colors.muted, marginTop: -8 },
  form: { gap: 12 },
  station: { minHeight: space.tap, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 10, backgroundColor: colors.white },
  stationLabel: { color: colors.muted, fontSize: 13 },
  stationValue: { color: colors.text, fontSize: 18, fontWeight: '700' },
  modal: { flex: 1, backgroundColor: colors.bg, padding: 16, gap: 12 },
  modalTitle: { fontSize: 22, fontWeight: '700', color: colors.text },
  search: {
    minHeight: space.tap,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    backgroundColor: colors.white,
    fontSize: 16,
  },
  row: { minHeight: space.tap, justifyContent: 'center', borderBottomWidth: 1, borderColor: colors.line },
  rowText: { fontSize: 16, color: colors.text },
  empty: { color: colors.muted, padding: 12 },
  days: { gap: 8, paddingVertical: 8 },
  counts: { flexDirection: 'row', gap: 8, paddingVertical: 8 },
  favourite: { minHeight: 48, justifyContent: 'center' },
  section: { fontSize: 18, fontWeight: '700', color: colors.text },
  day: { minHeight: 44, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, justifyContent: 'center', backgroundColor: colors.white },
  dayOn: { backgroundColor: colors.brand700, borderColor: colors.brand700 },
  dayText: { color: colors.text, fontWeight: '600' },
  dayTextOn: { color: colors.white },
})
