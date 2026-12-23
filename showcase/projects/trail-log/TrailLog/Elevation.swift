import CoreLocation

/// Metres climbed. Small changes are noise from the sensor, so a climb counts
/// only once it passes `threshold`.
func elevationGain(_ points: [CLLocation], threshold: Double = 3) -> Double {
    guard var low = points.first?.altitude else { return 0 }
    var gain = 0.0
    for point in points.dropFirst() {
        if point.altitude > low + threshold {
            gain += point.altitude - low
            low = point.altitude
        } else if point.altitude < low {
            low = point.altitude
        }
    }
    return gain
}
