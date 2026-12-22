package com.nexus.assistant.v2

import com.nexus.assistant.v2.agent.planner.ToolCallParser
import com.nexus.assistant.v2.agent.planner.ToolParseResult
import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ToolCallParserTest {
    private lateinit var parser: ToolCallParser

    @Before
    fun setUp() {
        parser = ToolCallParser(ToolRegistry.createPhase1Catalog())
    }

    @Test
    fun parsesValidBooleanToolCall() {
        val raw = """{"toolName":"device.torch.set","arguments":{"enabled":true},"expectedChange":"Torch turns on"}"""
        val res = parser.parse(raw, source = ActionSource.USER_DIRECT)
        assertTrue(res is ToolParseResult.Valid)
        val call = (res as ToolParseResult.Valid).call
        assertEquals("device.torch.set", call.toolName)
        assertEquals("true", call.arguments["enabled"])
    }

    @Test
    fun rejectsMalformedJson() {
        val res = parser.parse("{not valid json")
        assertTrue(res is ToolParseResult.Invalid)
        assertEquals("MALFORMED_JSON", (res as ToolParseResult.Invalid).errorCode)
    }

    @Test
    fun rejectsUnknownTool() {
        val res = parser.parse("""{"toolName":"shell.exec","arguments":{}}""")
        assertTrue(res is ToolParseResult.Invalid)
        assertEquals("UNKNOWN_TOOL", (res as ToolParseResult.Invalid).errorCode)
    }

    @Test
    fun rejectsUnknownTopLevelField() {
        val res = parser.parse("""{"toolName":"device.battery.read","arguments":{},"approveAutomatically":true}""")
        assertTrue(res is ToolParseResult.Invalid)
        assertEquals("UNKNOWN_FIELD", (res as ToolParseResult.Invalid).errorCode)
    }

    @Test
    fun rejectsUnknownArgument() {
        val res = parser.parse("""{"toolName":"device.torch.set","arguments":{"enabled":true,"extra":1}}""")
        assertTrue(res is ToolParseResult.Invalid)
        assertEquals("UNKNOWN_ARGUMENT", (res as ToolParseResult.Invalid).errorCode)
    }

    @Test
    fun rejectsMissingRequiredArgument() {
        val res = parser.parse("""{"toolName":"comm.whatsapp.send","arguments":{"target":"Alice"}}""")
        assertTrue(res is ToolParseResult.Invalid)
        assertEquals("MISSING_ARGUMENT", (res as ToolParseResult.Invalid).errorCode)
    }

    @Test
    fun rejectsWrongArgumentType() {
        val res = parser.parse("""{"toolName":"device.torch.set","arguments":{"enabled":"yes"}}""")
        assertTrue(res is ToolParseResult.Invalid)
        assertEquals("INVALID_TYPE", (res as ToolParseResult.Invalid).errorCode)
    }
}
