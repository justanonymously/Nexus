-keepclassmembers class com.nexus.assistant.NexusNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}

-keep class com.nexus.assistant.MainActivity { *; }
-keep class com.nexus.assistant.NexusOverlayService { *; }
-keep class com.nexus.assistant.NexusAccessibilityService { *; }
-keep class com.nexus.assistant.NexusNotificationListenerService { *; }
-keep class com.nexus.assistant.NexusReminderReceiver { *; }
-keep class com.nexus.assistant.NexusBackgroundWorker { *; }
-keep class com.nexus.assistant.NexusVoiceService { *; }
-keep class com.nexus.assistant.NexusLocalGemmaManager { *; }
-keep class com.google.ai.edge.litertlm.** { *; }
-dontwarn com.google.ai.edge.litertlm.**
-keep class com.google.ai.edge.litert.** { *; }
-dontwarn com.google.ai.edge.litert.**
-keep class org.json.** { *; }
-dontwarn org.json.**
