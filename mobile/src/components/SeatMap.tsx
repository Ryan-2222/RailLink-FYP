import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Path, Rect, Text as SvgText } from 'react-native-svg'
import type { Seat } from '../../../shared/src/types'
import { buildLayout, describeSeat, type LayoutSeat } from '../../../shared/src/seatLayout'
import { FRONT, PAD, placeSeats, SEAT, VESTIBULE, WALL } from '../../../shared/src/seatGeometry'
import { colors } from '@/lib/theme'

export function SeatMap({
  seats,
  selected,
  conflicts = [],
  disabled = false,
  label,
  onToggle,
}: {
  seats: Seat[]
  selected: string[]
  conflicts?: string[]
  disabled?: boolean
  label: string
  onToggle: (seatNo: string) => void
}) {
  const layout = buildLayout(seats)
  const geometry = placeSeats(layout)
  const [width, setWidth] = useState(0)
  const scale = width > 0 ? width / geometry.width : 1

  return (
    <View>
      <Text style={styles.front}>Front of the train is at the top.</Text>
      <View accessible={false} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%' }}>
        {width > 0 && (
          <View style={{ width, height: geometry.height * scale }}>
            <Svg
              width={width}
              height={geometry.height * scale}
              viewBox={`0 0 ${geometry.width} ${geometry.height}`}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <SvgText x={geometry.width / 2} y={16} textAnchor="middle" fill={colors.muted} fontSize={11} fontWeight="700">
                Front of train
              </SvgText>
              <Rect
                x={PAD}
                y={FRONT}
                width={geometry.bodyW}
                height={geometry.height - FRONT - 4}
                rx={26}
                fill="#f1f5f9"
                stroke={colors.seatEdge}
                strokeWidth={WALL / 2}
              />
              {geometry.sections.map((section) => (
                <SvgText
                  key={section.label}
                  x={geometry.width / 2}
                  y={section.y + 16}
                  textAnchor="middle"
                  fill={section.business ? colors.seatBusinessEdge : colors.muted}
                  fontSize={11}
                  fontWeight="700"
                >
                  {section.label}
                </SvgText>
              ))}
              {geometry.rowLabels.map((row) => (
                <SvgText key={`${row.row}-${row.y}`} x={row.x} y={row.y + 4} textAnchor="middle" fill={colors.muted} fontSize={11}>
                  {row.row}
                </SvgText>
              ))}
              {geometry.placed.map((placed) => (
                <SeatGlyph
                  key={placed.seat.seat_no}
                  seat={placed.seat}
                  x={placed.x}
                  y={placed.y}
                  selected={selected.includes(placed.seat.seat_no)}
                  conflict={conflicts.includes(placed.seat.seat_no)}
                />
              ))}
              <SvgText x={geometry.width / 2} y={geometry.height - VESTIBULE / 2} textAnchor="middle" fill={colors.muted} fontSize={10}>
                Doors
              </SvgText>
            </Svg>
            {geometry.placed.map((placed) => {
              const chosen = selected.includes(placed.seat.seat_no)
              const blocked = disabled || placed.seat.taken
              return (
                <Pressable
                  key={placed.seat.seat_no}
                  accessibilityRole="checkbox"
                  accessibilityLabel={`${label}. ${describeSeat(placed.seat, chosen)}`}
                  accessibilityState={{ checked: chosen, disabled: blocked }}
                  disabled={blocked}
                  onPress={() => onToggle(placed.seat.seat_no)}
                  hitSlop={4}
                  style={{
                    position: 'absolute',
                    left: placed.x * scale,
                    top: placed.y * scale,
                    width: SEAT * scale,
                    height: SEAT * scale,
                  }}
                />
              )
            })}
          </View>
        )}
      </View>
      <SeatLegend />
    </View>
  )
}

function SeatGlyph({
  seat,
  x,
  y,
  selected,
  conflict,
}: {
  seat: LayoutSeat
  x: number
  y: number
  selected: boolean
  conflict: boolean
}) {
  const sold = seat.taken
  const business = seat.seatClass === 'business'
  const fill = sold ? colors.seatSold : selected ? colors.seatSelected : business ? colors.seatBusiness : colors.seatAvailable
  const stroke = sold ? colors.seatEdge : selected ? colors.seatSelectedEdge : business ? colors.seatBusinessEdge : colors.seatEdge
  const ink = selected ? colors.white : business ? '#78350f' : colors.text
  return (
    <>
      <Rect x={x} y={y} width={SEAT} height={SEAT - 4} rx={8} fill={fill} stroke={stroke} strokeWidth={2} />
      <Rect x={x + 3} y={y + SEAT - 11} width={SEAT - 6} height={8} rx={4} fill={sold ? colors.seatSoldMark : stroke} />
      {business && !sold && <Rect x={x + 10} y={y + 3} width={SEAT - 20} height={3} rx={1.5} fill={colors.seatBusinessEdge} />}
      {sold ? (
        <Path
          d={`M${x + 13} ${y + 8} l14 14 M${x + 27} ${y + 8} l-14 14`}
          stroke={colors.seatSoldMark}
          strokeWidth={3}
          strokeLinecap="round"
        />
      ) : selected ? (
        <>
          <Path
            d={`M${x + 12} ${y + 12} l5 5 l10 -10`}
            stroke={colors.white}
            strokeWidth={3}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <SvgText x={x + SEAT / 2} y={y + 28} textAnchor="middle" fill={ink} fontSize={9} fontWeight="700">
            {seat.seat_no}
          </SvgText>
        </>
      ) : (
        <SvgText x={x + SEAT / 2} y={y + 22} textAnchor="middle" fill={ink} fontSize={11} fontWeight="700">
          {seat.seat_no}
        </SvgText>
      )}
      {conflict && (
        <Rect
          x={x - 4}
          y={y - 4}
          width={SEAT + 8}
          height={SEAT + 4}
          rx={11}
          fill="none"
          stroke={colors.danger}
          strokeWidth={2.5}
          strokeDasharray="5 3"
        />
      )}
    </>
  )
}

function SeatLegend() {
  const items = [
    { label: 'Available', fill: colors.seatAvailable, stroke: colors.seatEdge },
    { label: 'Selected', fill: colors.seatSelected, stroke: colors.seatSelectedEdge },
    { label: 'Sold', fill: colors.seatSold, stroke: colors.seatEdge },
    { label: 'Business', fill: colors.seatBusiness, stroke: colors.seatBusinessEdge },
  ]
  return (
    <View accessibilityLabel="Seat key" style={styles.legend}>
      {items.map((item) => (
        <View key={item.label} style={styles.legendItem}>
          <View style={[styles.swatch, { backgroundColor: item.fill, borderColor: item.stroke }]} />
          <Text style={styles.legendText}>{item.label}</Text>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  front: { textAlign: 'center', color: colors.muted, marginBottom: 8 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 12, marginTop: 12 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swatch: { width: 18, height: 18, borderRadius: 4, borderWidth: 2 },
  legendText: { color: colors.text, fontSize: 14 },
})
