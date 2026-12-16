import UIKit
import Capacitor

// The app's one window is built here: the shell follows the UIScene lifecycle
// (Capacitor 8.5 and later). An app built with the iOS 27 SDK that has no
// scene delegate does not launch on iOS 27.
//
// With a scene manifest in Info.plist, iOS brings two things here that it used
// to bring to AppDelegate: a URL the app is opened with, and a universal link.
// Both are handed to SceneDelegateProxy, which posts the same notifications the
// App plugin has always listened for and keeps the URL the app was launched
// with, so the web side's appUrlOpen listener and App.getLaunchUrl()
// (frontend/src/services/pushNavigation.js) see no difference. On a cold start
// the proxy holds the URL from the connection options and replays it once the
// bridge's view has appeared, because no plugin is listening before that.
//
// The window and the bridge view controller are made in code, so the scene
// manifest names no storyboard. With UISceneStoryboardFile set, iOS would also
// build a CAPBridgeViewController from Main.storyboard on every launch, a
// second one nobody uses.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = CAPBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
