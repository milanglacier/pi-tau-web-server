import Testing
@testable import TrailLog

@Test func ignoresSmallChanges() {
    #expect(elevationGain(track(altitudes: [100, 101, 100, 102, 101])) == 0)
}
