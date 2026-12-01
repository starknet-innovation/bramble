import BrambleCore
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// Unsolicited remote art loads only on request. Decode a bounded raster thumbnail in ImageIO.
struct NftImage: View {
    @Environment(\.skin) private var skin
    let item: NftGalleryItem
    let transport: PortfolioTransport
    @State private var requested = false
    @State private var image: UIImage?
    @State private var finished = false

    var body: some View {
        VStack(spacing: BrambleSpace.sm) {
            if let image {
                Image(uiImage: image).resizable().scaledToFit().accessibilityHidden(true)
            } else {
                BrambleIcon(.image)
                    .foregroundStyle(skin.muted)
                    .frame(maxWidth: .infinity)
                    .padding(BrambleSpace.xl)
                    .background(skin.panel, in: FieldShape())
                    .accessibilityHidden(true)
                if item.artUnavailable || finished {
                    StatusLine(text: "Art unavailable")
                } else if requested {
                    ProgressView()
                } else if item.image.hasPrefix("https://") {
                    PillButton("Show art", kind: .secondary) { requested = true }
                }
            }
        }
        .task(id: requested) {
            let uri = item.image
            guard !uri.isEmpty, requested || uri.hasPrefix("data:image/") else { return }
            let thumbnail = await NftRaster.load(uri, via: transport)
            guard !Task.isCancelled else { return }
            image = thumbnail
            finished = true
        }
    }
}

private enum NftRaster {
    static let byteLimit: UInt64 = 4_194_304
    static let thumbnailEdge = 1_024
    static let sourceEdges = 1...4_096
    static let maxEncodedBytes = 8_388_608
    static let successfulStatuses: Range<UInt16> = 200..<300
    static let formats: Set<String> = [
        UTType.png.identifier, UTType.jpeg.identifier, UTType.gif.identifier, UTType.webP.identifier
    ]

    nonisolated static func load(_ uri: String, via transport: PortfolioTransport) async -> UIImage? {
        let bytes: Data?
        if uri.hasPrefix("data:image/"), let comma = uri.firstIndex(of: ","),
           uri[..<comma].hasSuffix(";base64"), uri.utf8.count <= maxEncodedBytes {
            bytes = Data(base64Encoded: String(uri[uri.index(after: comma)...]))
        } else if uri.hasPrefix("https://") {
            let outcome = await transport.perform(HttpRequest(
                method: .get,
                url: uri,
                headers: [],
                body: nil,
                maxBodyBytes: byteLimit,
                deadlineMs: rpcLimits().deadlineMs
            ))
            bytes = successfulStatuses.contains(outcome.status) ? outcome.body : nil
        } else {
            return nil
        }
        guard let bytes, UInt64(bytes.count) <= byteLimit,
              let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let kind = CGImageSourceGetType(source), formats.contains(kind as String),
              let bounds = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
              let width = bounds[kCGImagePropertyPixelWidth as String] as? Int, sourceEdges.contains(width),
              let height = bounds[kCGImagePropertyPixelHeight as String] as? Int, sourceEdges.contains(height),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: thumbnailEdge
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: thumbnail)
    }
}
