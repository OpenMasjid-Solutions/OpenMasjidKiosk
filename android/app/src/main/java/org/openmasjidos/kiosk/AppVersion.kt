// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

package org.openmasjidos.kiosk

/** Whether [latest] is a newer release than [installed]. "0.15.0" is newer than its own development
 *  build "0.15.0-dev.3", which is newer than "0.14.0". The panel's copy is versionNewer in changelog.ts. */
internal fun isNewerVersion(latest: String, installed: String): Boolean {
    fun numbers(part: String) = part.split('.').map { it.toIntOrNull() ?: 0 }
    fun compare(a: List<Int>, b: List<Int>): Int =
        (0 until maxOf(a.size, b.size)).firstNotNullOfOrNull { i ->
            (a.getOrElse(i) { 0 }).compareTo(b.getOrElse(i) { 0 }).takeIf { it != 0 }
        } ?: 0
    val (a, b) = latest.trim() to installed.trim()
    val release = compare(numbers(a.substringBefore('-')), numbers(b.substringBefore('-')))
    if (release != 0) return release > 0
    if ('-' !in a || '-' !in b) return '-' !in a && '-' in b
    return compare(numbers(a.substringAfter('-')), numbers(b.substringAfter('-'))) > 0
}
