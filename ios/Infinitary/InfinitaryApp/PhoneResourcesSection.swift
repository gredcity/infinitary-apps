import InfinitaryKit
import SwiftUI

/// Resources at the top of Settings → Devices (docs/ios.md, "Resources in Devices"): the computer and each other
/// computer that runs work, with what its reporting permission lets this device read. It reads only while it shows.
struct PhoneResourcesSection: View {
    let session: ReadOnlySession
    @State private var resources: PhoneResources?

    var body: some View {
        let summary = resources?.summary ?? PhoneResourceHold.waiting(homeName: session.mac.name)
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            Text(PhoneMessages.resourceDashboardTitle()).font(PhoneFont.headline).accessibilityAddTraits(.isHeader)
            Text(PhoneMessages.resourceDashboardPartial()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
            ForEach(summary.rows) { row in
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.name).font(PhoneFont.subheadline).fontWeight(.semibold)
                    Text(row.reading).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    if let holds = row.holds {
                        Text(holds).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    }
                    ForEach(row.priorities, id: \.self) { line in
                        Text(line).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    }
                }
                .accessibilityIdentifier("resource-row-\(row.id.isEmpty ? "home" : row.id)")
            }
        }
        .task {
            let following = resources ?? PhoneResources(session: session)
            resources = following
            await following.follow()
        }
    }
}
