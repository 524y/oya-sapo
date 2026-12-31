# WebRTC のネイティブライブラリは、Java のクラスとメンバーを名前で参照する。ライブラリに規則が含まれないため、
# ここで指定する。指定しない場合、ビルドは成功するが、参照先のクラスが配布用の APK に残らない。
-keep class org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }
# ライブラリに含まれないクラスへの参照。参照元の JniZero.setJniClassLoader は、ライブラリ内から呼び出されない。
-dontwarn org.jni_zero.JniZeroJni
