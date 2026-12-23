import CoreLocation

@Observable
final class HikeRecorder {
    private(set) var points: [CLLocation] = []
    private(set) var isPaused = false

    func record() async throws {
        for try await update in CLLocationUpdate.liveUpdates(.fitness) {
            guard !isPaused, let location = update.location else { continue }
            guard location.horizontalAccuracy < 30 else { continue }
            points.append(location)
        }
    }
}
