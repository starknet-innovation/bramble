package org.bramble.wallet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A lock invalidates every ticket taken before it, and none taken after it. */
class SessionGuardTest {
    @Test
    fun aLockInvalidatesEarlierTickets() {
        val guard = SessionGuard()
        val before = guard.ticket()
        assertTrue(guard.isCurrent(before))
        guard.end()
        assertFalse("a result that lands after a lock is dropped", guard.isCurrent(before))
        val after = guard.ticket()
        assertTrue(guard.isCurrent(after))
        guard.end()
        guard.end()
        assertFalse(guard.isCurrent(after))
    }

    @Test
    fun sessionEndedIsACancellation() {
        assertTrue(SessionEndedException() is kotlinx.coroutines.CancellationException)
    }

    @Test
    fun endRunsListenersInOrder() {
        val guard = SessionGuard()
        val calls = mutableListOf<String>()
        guard.onEnd { calls += "first" }
        guard.onEnd { calls += "second" }
        guard.end()
        assertEquals(listOf("first", "second"), calls)
    }

    @Test
    fun aClosedListenerDoesNotRun() {
        val guard = SessionGuard()
        var calls = 0
        guard.onEnd { calls++ }.close()
        guard.end()
        assertEquals(0, calls)
    }

    @Test
    fun closingDuringDispatchIsSafe() {
        val guard = SessionGuard()
        val calls = mutableListOf<String>()
        val handles = mutableListOf<AutoCloseable>()
        handles +=
            guard.onEnd {
                calls += "first"
                handles.forEach { it.close() }
            }
        handles += guard.onEnd { calls += "second" }
        guard.end()
        assertEquals("the snapshot still runs the second listener", listOf("first", "second"), calls)
        guard.end()
        assertEquals("both are gone after the first end", listOf("first", "second"), calls)
    }

    @Test
    fun epochMovesBeforeListenersRun() {
        val guard = SessionGuard()
        val before = guard.ticket()
        var currentInListener = true
        guard.onEnd { currentInListener = guard.isCurrent(before) }
        guard.end()
        assertFalse(currentInListener)
    }
}
