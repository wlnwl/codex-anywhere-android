package local.ai.anywhere;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;

/** Executes one command using the phone's app user or its existing su provider. */
final class LocalShell {
    static final int MAX_COMMAND_LENGTH = 8_192;
    private static final int MAX_OUTPUT_BYTES = 32 * 1024;
    static final long COMMAND_TIMEOUT_MS = 30_000;
    private static final long PROBE_TIMEOUT_MS = 45_000;

    enum Status { EXITED, TIMED_OUT, CANCELLED, START_FAILED }

    static final class Result {
        final Status status;
        final int exitCode;
        final String output;
        final boolean truncated;

        Result(Status status, int exitCode, String output, boolean truncated) {
            this.status = status;
            this.exitCode = exitCode;
            this.output = output;
            this.truncated = truncated;
        }

        boolean hasRoot() {
            if (status != Status.EXITED || exitCode != 0) return false;
            for (String line : output.split("\n")) if ("0".equals(line.trim())) return true;
            return false;
        }
    }

    static Execution probeRoot() {
        return new Execution(PROBE_TIMEOUT_MS, "su", "-c", "/system/bin/id -u");
    }

    static Execution command(String command, boolean root, long timeoutMs) {
        if (command == null || command.trim().isEmpty() || command.length() > MAX_COMMAND_LENGTH
                || command.indexOf('\0') >= 0 || timeoutMs <= 0 || timeoutMs > COMMAND_TIMEOUT_MS) {
            throw new IllegalArgumentException("invalid_shell_command");
        }
        if (root) {
            String guard = "[ \"$(/system/bin/id -u)\" = 0 ] || { echo 'Root access denied' >&2; exit 126; }\n";
            return new Execution(timeoutMs, "su", "-c", guard + command);
        }
        return new Execution(timeoutMs, "/system/bin/sh", "-c", command);
    }

    static final class Execution {
        private final long timeoutMs;
        private final String[] argv;
        private volatile boolean cancelled;
        private volatile Thread worker;

        Execution(long timeoutMs, String... argv) {
            this.timeoutMs = timeoutMs;
            this.argv = argv.clone();
        }

        void cancel() {
            cancelled = true;
            Thread running = worker;
            if (running != null) running.interrupt();
        }

        Result run() {
            worker = Thread.currentThread();
            try { return execute(); }
            finally { worker = null; }
        }

        private Result execute() {
            Capture capture = new Capture();
            if (cancelled) return capture.result(Status.CANCELLED, -1);
            Process child;
            try {
                child = new ProcessBuilder(argv).redirectErrorStream(true).start();
            } catch (IOException | SecurityException error) {
                return capture.result(cancelled ? Status.CANCELLED : Status.START_FAILED, -1);
            }
            try {
                if (cancelled) return capture.result(Status.CANCELLED, -1);
                try { child.getOutputStream().close(); } catch (IOException ignored) { /* Child may already have exited. */ }
                Thread reader = new Thread(() -> drain(child.getInputStream(), capture), "aianywhere-phone-shell-output");
                reader.setDaemon(true);
                reader.start();
                boolean exited = child.waitFor(timeoutMs, TimeUnit.MILLISECONDS);
                if (!exited) child.destroyForcibly();
                reader.join(750);
                if (reader.isAlive()) capture.markTruncated();
                if (cancelled) return capture.result(Status.CANCELLED, -1);
                return exited ? capture.result(Status.EXITED, child.exitValue()) : capture.result(Status.TIMED_OUT, -1);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return capture.result(Status.CANCELLED, -1);
            } finally {
                if (child.isAlive()) child.destroyForcibly();
            }
        }
    }

    private static void drain(InputStream input, Capture capture) {
        byte[] buffer = new byte[4_096];
        try (InputStream stream = input) {
            for (int count; (count = stream.read(buffer)) != -1;) capture.append(buffer, count);
        } catch (IOException ignored) { /* The process or output stream was closed. */ }
    }

    private static final class Capture {
        private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        private boolean truncated;

        synchronized void append(byte[] data, int length) {
            int keep = Math.min(length, MAX_OUTPUT_BYTES - bytes.size());
            bytes.write(data, 0, keep);
            if (keep < length) truncated = true;
        }

        synchronized void markTruncated() { truncated = true; }

        synchronized Result result(Status status, int exitCode) {
            byte[] captured = bytes.toByteArray();
            try {
                String text = StandardCharsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPLACE)
                        .onUnmappableCharacter(CodingErrorAction.REPLACE)
                        .replaceWith("?").decode(ByteBuffer.wrap(captured)).toString();
                return new Result(status, exitCode, text, truncated);
            } catch (CharacterCodingException impossible) {
                return new Result(status, exitCode, "", true);
            }
        }
    }
}
