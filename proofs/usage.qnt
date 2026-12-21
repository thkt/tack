module usage {
  pure val sessions = 1.to(5)
  var peak: int -> int
  var beforeReview: int -> int
  var reviewing: bool
  var total: int
  var event: { session: int, reading: int, review: bool, restart: bool }

  action init = all {
    peak' = sessions.mapBy(_ => 0),
    beforeReview' = sessions.mapBy(_ => 0),
    reviewing' = false,
    total' = 0,
    event' = { session: 0, reading: 0, review: false, restart: false },
  }

  action step = {
    nondet id = sessions.oneOf()
    nondet value = 0.to(10).oneOf()
    nondet phase = 1.to(5).oneOf()
    nondet restart = Bool.oneOf()
    val active = reviewing or phase == 1
    val previous = peak.get(id)
    val delta = if (value > previous) value - previous else 0
    val nextPeak = peak.set(id, if (value > previous) value else previous)
    all {
      event' = { session: id, reading: value, review: phase == 1, restart: restart },
      peak' = nextPeak,
      beforeReview' = if (active) beforeReview else nextPeak,
      reviewing' = active,
      total' = if (active) total + delta else total,
    }
  }

  val exact = total == sessions.fold(0, (sum, id) => sum + peak.get(id) - beforeReview.get(id))
}
