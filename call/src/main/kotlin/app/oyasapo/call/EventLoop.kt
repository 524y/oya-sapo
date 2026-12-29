package app.oyasapo.call

/**
 * 通話の処理を1つのスレッドで、登録した順に実行する。
 * 待機時間もここで管理し、テストでは仮想の時刻に置き換える。
 */
interface EventLoop {
    /** delayMillis の経過後に task を実行する。どのスレッドからも呼び出せる。 */
    fun schedule(delayMillis: Long, task: () -> Unit): Timer

    fun post(task: () -> Unit) {
        schedule(0, task)
    }
}

fun interface Timer {
    /** task がまだ実行されていない場合に取り消す。EventLoop のスレッドで呼び出す。 */
    fun cancel()
}
