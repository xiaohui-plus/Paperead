package com.paperead.desktop

// Standalone JVM policy test; no Android calls are made, so no real device is needed.
fun main() {
    check(SharedPdfInbox.safeName("论文.PDF") == "论文.pdf")
    check(SharedPdfInbox.safeName("../a\\b:<c>|d.pdf").none { it in "/\\:<>|" })
    check(SharedPdfInbox.safeName(null) == "共享文献.pdf")
    check(SharedPdfInbox.safeName("evil\u202Efdp").none { it == '\u202E' })
    check(SharedPdfInbox.safeName("x".repeat(500)).length == 124)
    check(SharedPdfInbox.hasPdfHeader("%PDF-1.7\n".toByteArray()))
    check(SharedPdfInbox.hasPdfHeader((ByteArray(20) + "%PDF-1.4".toByteArray())))
    check(!SharedPdfInbox.hasPdfHeader("not a PDF".toByteArray()))
    check(!SharedPdfInbox.hasPdfHeader(ByteArray(1024) + "%PDF-1.7".toByteArray()))
    check(!SharedPdfInbox.hasPdfHeader(ByteArray(0)))
    println("PASS Android native PDF name/header policy (10 assertions)")
}
