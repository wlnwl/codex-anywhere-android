package local.codex.anywhere;

import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;

/** Native line icons drawn at the same optical size across the chat controls. */
final class UiIcon extends Drawable {
    enum Shape { SESSIONS, MORE, TERMINAL, SEND, DOT, CHEVRON_DOWN }

    private final Shape shape;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();

    UiIcon(Shape shape, int color) {
        this.shape = shape;
        paint.setColor(color);
        paint.setStrokeWidth(1.7f);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeJoin(Paint.Join.ROUND);

        if (shape == Shape.TERMINAL) {
            path.moveTo(4.5f, 6.5f);
            path.lineTo(10, 12);
            path.lineTo(4.5f, 17.5f);
            path.moveTo(13, 17.5f);
            path.lineTo(19.5f, 17.5f);
        } else if (shape == Shape.SEND) {
            path.moveTo(7, 11);
            path.lineTo(12, 6);
            path.lineTo(17, 11);
            path.moveTo(12, 6);
            path.lineTo(12, 18);
        } else if (shape == Shape.CHEVRON_DOWN) {
            path.moveTo(6.5f, 9.5f);
            path.lineTo(12, 15);
            path.lineTo(17.5f, 9.5f);
        }
    }

    @Override public void draw(Canvas canvas) {
        Rect bounds = getBounds();
        int saved = canvas.save();
        canvas.translate(bounds.left, bounds.top);
        canvas.scale(bounds.width() / 24f, bounds.height() / 24f);
        if (shape == Shape.MORE || shape == Shape.DOT) {
            paint.setStyle(Paint.Style.FILL);
            if (shape == Shape.DOT) canvas.drawCircle(12, 12, 10, paint);
            else {
                canvas.drawCircle(6, 12, 1.45f, paint);
                canvas.drawCircle(12, 12, 1.45f, paint);
                canvas.drawCircle(18, 12, 1.45f, paint);
            }
        } else {
            paint.setStyle(Paint.Style.STROKE);
            if (shape == Shape.SESSIONS) {
                canvas.drawRoundRect(3.5f, 5, 20.5f, 19, 2.75f, 2.75f, paint);
                canvas.drawLine(10, 5, 10, 19, paint);
            } else {
                canvas.drawPath(path, paint);
            }
        }
        canvas.restoreToCount(saved);
    }

    @Override public void setAlpha(int alpha) {
        paint.setAlpha(alpha);
        invalidateSelf();
    }

    @Override public void setColorFilter(ColorFilter filter) {
        paint.setColorFilter(filter);
        invalidateSelf();
    }

    @Override public int getOpacity() { return PixelFormat.TRANSLUCENT; }
}
