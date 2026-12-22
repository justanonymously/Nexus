package com.nexus.assistant.v2

import com.nexus.assistant.v2.agent.planner.LocalIntentPlanner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class LocalIntentPlannerTest {
    @Test
    fun mapsCommonDeviceAndScreenCommandsToTypedToolCalls() {
        val battery = LocalIntentPlanner.plan("check battery status")
        assertNotNull(battery)
        assertEquals("device.battery.read", battery!!.calls.first().toolName)

        val torch = LocalIntentPlanner.plan("flashlight on")
        assertNotNull(torch)
        assertEquals("device.torch.set", torch!!.calls.first().toolName)
        assertEquals("true", torch.calls.first().arguments["enabled"])

        val vol = LocalIntentPlanner.plan("set volume 80")
        assertNotNull(vol)
        assertEquals("device.volume.set", vol!!.calls.first().toolName)
        assertEquals("80", vol.calls.first().arguments["percent"])

        val app = LocalIntentPlanner.plan("open YouTube")
        assertNotNull(app)
        assertEquals("apps.launch", app!!.calls.first().toolName)
        assertEquals("com.google.android.youtube", app.calls.first().arguments["packageName"])

        val call = LocalIntentPlanner.plan("call 12345")
        assertNotNull(call)
        assertEquals("comm.call.place", call!!.calls.first().toolName)
    }

    @Test
    fun returnsNullForOpenEndedQueries() {
        assertNull(LocalIntentPlanner.plan("explain quantum entanglement in simple terms"))
    }
}
