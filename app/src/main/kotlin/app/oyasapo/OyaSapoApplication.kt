package app.oyasapo

import android.app.Application

open class OyaSapoApplication : Application() {
    /** 画面とサービスで共有する。アプリの画面が破棄されても、通話中は維持する。 */
    lateinit var controller: CallController
        private set

    override fun onCreate() {
        super.onCreate()
        controller = createController()
    }

    protected open fun createController() = CallController(this)
}
