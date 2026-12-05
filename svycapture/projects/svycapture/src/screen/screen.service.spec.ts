import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ServoyPublicService } from '@servoy/public';

// html2canvas renders the DOM into a canvas, jsdom cannot do that: it is mocked and
// hands back a fake canvas whose toDataURL is checked.
vi.mock('html2canvas', () => ({ default: vi.fn() }));
import html2canvas from 'html2canvas';

import { SvyCaptureScreen } from './screen.service';

// ---------------------------------------------------------------------------
// SvyCaptureScreen takes a screenshot either through html2canvas (capture) or through
// the browser screen sharing api (captureViaDisplayMedia). getDisplayMedia, the video
// stream and the canvas 2d context are all faked, jsdom has none of them.
// ---------------------------------------------------------------------------

const fakeCanvas = (url = 'data:image/png;base64,AAAA') => ({ toDataURL: vi.fn(() => url) });

describe('SvyCaptureScreen', () => {
    let service: SvyCaptureScreen;

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [SvyCaptureScreen, { provide: ServoyPublicService, useValue: {} }]
        });
        service = TestBed.inject(SvyCaptureScreen);
        vi.mocked(html2canvas).mockReset();
    });

    afterEach(() => {
        document.getElementById('videoCaptureCanvas')?.remove();
        document.querySelectorAll('.svy-body, .my-form').forEach(e => e.remove());
        vi.useRealTimers();
        vi.restoreAllMocks();
        delete (navigator as any).mediaDevices;
    });

    describe('capture', () => {
        it('renders .svy-body by default and returns an octet-stream data url', async () => {
            const body = document.createElement('div');
            body.className = 'svy-body';
            document.body.appendChild(body);
            const canvas = fakeCanvas();
            vi.mocked(html2canvas).mockResolvedValue(canvas as any);
            const callback = vi.fn();

            service.capture('', callback);
            await vi.waitFor(() => expect(callback).toHaveBeenCalled());

            expect(html2canvas).toHaveBeenCalledWith(body, { foreignObjectRendering: false, useCORS: true });
            expect(canvas.toDataURL).toHaveBeenCalledWith('image/png');
            expect(callback).toHaveBeenCalledWith('data:image/octet-stream;base64,AAAA');
        });

        it('renders the element with the given class name', async () => {
            const form = document.createElement('div');
            form.className = 'my-form';
            document.body.appendChild(form);
            vi.mocked(html2canvas).mockResolvedValue(fakeCanvas() as any);
            const callback = vi.fn();

            service.capture('my-form', callback);
            await vi.waitFor(() => expect(callback).toHaveBeenCalled());
            expect(vi.mocked(html2canvas).mock.calls[0][0]).toBe(form);
        });
    });

    describe('captureViaDisplayMedia', () => {
        let track: { stop: ReturnType<typeof vi.fn> };
        let stream: { getTracks: () => any[] };
        let getDisplayMedia: ReturnType<typeof vi.fn>;
        let drawImage: ReturnType<typeof vi.fn>;

        beforeEach(() => {
            track = { stop: vi.fn() };
            stream = { getTracks: () => [track] };
            getDisplayMedia = vi.fn(async () => stream);
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

            drawImage = vi.fn();
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as any);
            vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,BBBB');
            // jsdom refuses a non MediaStream srcObject, keep it as a plain property
            Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, writable: true, value: null });
        });

        afterEach(() => {
            delete (HTMLMediaElement.prototype as any).srcObject;
        });

        it('creates a hidden video, grabs a frame after 500ms, stops the stream and calls back', async () => {
            vi.useFakeTimers();
            const callback = vi.fn();

            service.captureViaDisplayMedia(callback);
            const video = document.getElementById('videoCaptureCanvas') as HTMLVideoElement;
            expect(video).not.toBeNull();
            expect(video.autoplay).toBe(true);
            expect(video.muted).toBe(true);
            expect(video.style.visibility).toBe('hidden');
            expect(getDisplayMedia).toHaveBeenCalledWith({ video: { width: window.innerWidth, height: window.innerHeight }, audio: false });

            await vi.advanceTimersByTimeAsync(0);
            expect(video.srcObject).toBe(stream);
            expect(callback).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(500);
            expect(drawImage).toHaveBeenCalledWith(video, 0, 0, expect.any(Number), expect.any(Number));
            expect(track.stop).toHaveBeenCalled();
            expect(video.srcObject).toBeNull();
            expect(callback).toHaveBeenCalledWith('data:image/octet-stream;base64,BBBB');
        });

        it('reuses an existing capture video', async () => {
            const existing = document.createElement('video');
            existing.id = 'videoCaptureCanvas';
            document.body.appendChild(existing);

            service.captureViaDisplayMedia(vi.fn());
            expect(document.querySelectorAll('#videoCaptureCanvas').length).toBe(1);
            expect(service.v).toBe(existing);
        });

        it('logs when the user does not allow screen sharing', async () => {
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            const error = new Error('NotAllowedError');
            getDisplayMedia.mockRejectedValueOnce(error);
            const callback = vi.fn();

            service.captureViaDisplayMedia(callback);
            await vi.waitFor(() => expect(log).toHaveBeenCalledWith(error));
            expect(callback).not.toHaveBeenCalled();
        });
    });
});
