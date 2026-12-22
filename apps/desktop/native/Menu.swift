// The editor and the detached index watcher can both own this accessory. Neither
// needs to keep an Electron window alive. Closing the parent's pipe removes it.
import AppKit

final class BackgroundMenu: NSObject {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)

    override init() {
        super.init()
        let icon = URL(fileURLWithPath: CommandLine.arguments[0])
            .deletingLastPathComponent().appendingPathComponent("courier-small.svg")
        if let image = NSImage(contentsOf: icon) {
            image.isTemplate = true
            image.size = NSSize(width: 17, height: 17)
            item.button?.image = image
        } else {
            item.button?.title = "SB"
        }
        item.button?.toolTip = "Second Brain"
        item.button?.setAccessibilityLabel("Second Brain")
        let menu = NSMenu()
        menu.addItem(withTitle: "Open Second Brain", action: #selector(openEditor), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Second Brain", action: #selector(quit), keyEquivalent: "").target = self
        item.menu = menu
    }

    @objc func openEditor() { report("open") }
    @objc func quit() { report("quit") }
}

func report(_ message: String) {
    print(message)
    fflush(stdout)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let menu = BackgroundMenu()
FileHandle.standardInput.readabilityHandler = { file in
    if file.availableData.isEmpty { exit(0) }
}
report("ready")
app.run()
