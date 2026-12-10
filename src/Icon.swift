import AppKit

let iconset = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
for base in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = base * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let transform = NSAffineTransform()
        transform.scale(by: CGFloat(pixels) / 1024)
        transform.concat()

        let frame = NSRect(x: 96, y: 96, width: 832, height: 832)
        let tile = NSBezierPath(roundedRect: frame, xRadius: 182, yRadius: 182)
        NSGradient(starting: NSColor(srgbRed: 0.96, green: 0.77, blue: 0.49, alpha: 1),
            ending: NSColor(srgbRed: 0.77, green: 0.44, blue: 0.22, alpha: 1))!.draw(in: tile, angle: 230)

        let grid = NSBezierPath()
        grid.lineWidth = 10
        for offset in stride(from: 262, through: 762, by: 125) {
            let position = CGFloat(offset)
            grid.move(to: NSPoint(x: position, y: 262))
            grid.line(to: NSPoint(x: position, y: 762))
            grid.move(to: NSPoint(x: 262, y: position))
            grid.line(to: NSPoint(x: 762, y: position))
        }
        NSColor(srgbRed: 0.33, green: 0.18, blue: 0.10, alpha: 0.9).setStroke()
        grid.stroke()

        for (x, y, color) in [(387.0, 637.0, NSColor(white: 0.12, alpha: 1)),
                             (637.0, 387.0, NSColor(white: 0.98, alpha: 1))] {
            let stone = NSBezierPath(ovalIn: NSRect(x: x - 76, y: y - 76, width: 152, height: 152))
            color.setFill()
            stone.fill()
        }
        NSGraphicsContext.restoreGraphicsState()
        let name = "icon_\(base)x\(base)" + (scale == 2 ? "@2x" : "") + ".png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: iconset.appendingPathComponent(name))
    }
}
