import MapKit
import SwiftUI

struct HikeMapView: View {
    let hike: Hike

    var body: some View {
        Map {
            MapPolyline(coordinates: hike.coordinates)
                .stroke(.orange, lineWidth: 4)
        }
        .mapStyle(.standard(elevation: .realistic))
    }
}
