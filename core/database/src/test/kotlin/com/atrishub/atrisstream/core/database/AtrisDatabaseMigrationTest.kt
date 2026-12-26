package com.atrishub.atrisstream.core.database

import androidx.sqlite.db.SupportSQLiteDatabase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

class AtrisDatabaseMigrationTest {

    @Test
    fun `MIGRATION_5_6 creates expected watch_progress and watchlist indexes`() {
        val executedSql = mutableListOf<String>()
        val fakeDb = Proxy.newProxyInstance(
            SupportSQLiteDatabase::class.java.classLoader,
            arrayOf(SupportSQLiteDatabase::class.java)
        ) { _, method, args ->
            if (method.name == "execSQL" && args != null && args.isNotEmpty() && args[0] is String) {
                executedSql += args[0] as String
            }
            when (method.returnType) {
                Boolean::class.javaPrimitiveType -> false
                Int::class.javaPrimitiveType -> 0
                Long::class.javaPrimitiveType -> 0L
                else -> null
            }
        } as SupportSQLiteDatabase

        assertEquals(5, AtrisDatabase.MIGRATION_5_6.startVersion)
        assertEquals(6, AtrisDatabase.MIGRATION_5_6.endVersion)

        AtrisDatabase.MIGRATION_5_6.migrate(fakeDb)

        assertEquals(4, executedSql.size)
        assertTrue(
            executedSql.any {
                it.contains("CREATE INDEX IF NOT EXISTS") &&
                    it.contains("index_watch_progress_sourceId_mediaId_updatedAt") &&
                    it.contains("ON watch_progress(sourceId, mediaId, updatedAt)")
            }
        )
        assertTrue(
            executedSql.any {
                it.contains("CREATE INDEX IF NOT EXISTS") &&
                    it.contains("index_watch_progress_canonicalId") &&
                    it.contains("ON watch_progress(canonicalId)")
            }
        )
        assertTrue(
            executedSql.any {
                it.contains("CREATE INDEX IF NOT EXISTS") &&
                    it.contains("index_watchlist_canonicalId") &&
                    it.contains("ON watchlist(canonicalId)")
            }
        )
        assertTrue(
            executedSql.any {
                it.contains("CREATE INDEX IF NOT EXISTS") &&
                    it.contains("index_watchlist_addedAt") &&
                    it.contains("ON watchlist(addedAt)")
            }
        )
    }
}
