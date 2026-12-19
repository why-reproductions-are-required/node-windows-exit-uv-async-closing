# node.exe aborts at exit with `!(handle->flags & UV_HANDLE_CLOSING)` on Windows

Work in progress. The GitHub Actions workflow runs a short script many times on
`windows-latest` and counts the processes that print

```text
Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 94
```

and exit with code 0xC0000409 (3221226505) after the script printed its output.
