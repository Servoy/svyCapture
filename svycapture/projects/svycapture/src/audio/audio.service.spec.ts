import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ServoyPublicService } from '@servoy/public';

import { SvyCaptureAudio } from './audio.service';

// ---------------------------------------------------------------------------
// SvyCaptureAudio records the microphone with MediaRecorder and draws the waveform with
// an AnalyserNode on a canvas overlay. jsdom has none of getUserMedia, MediaRecorder,
// AudioContext or a 2d canvas context, so small fakes are installed on the globals.
// requestAnimationFrame is captured instead of looping, so draw() runs once per call.
// ---------------------------------------------------------------------------

class FakeMediaRecorder {
    static last: FakeMediaRecorder;
    onstop: (() => void) | null = null;
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    start = vi.fn();
    stop = vi.fn(() => this.onstop?.());
    constructor(public stream: unknown) { FakeMediaRecorder.last = this; }
}

class FakeAudioContext {
    static created = 0;
    source = { connect: vi.fn() };
    analyser: any;
    constructor() { FakeAudioContext.created++; }
    createMediaStreamSource = vi.fn(() => this.source);
    createAnalyser = vi.fn(() => {
        this.analyser = {
            fftSize: 0,
            frequencyBinCount: 4,
            // a small waveform so draw() takes both the moveTo and the lineTo branch
            getByteTimeDomainData: vi.fn((arr: Uint8Array) => arr.set([128, 64, 192, 128]))
        };
        return this.analyser;
    });
}

function fakeContext2d() {
    return { fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), fillStyle: '', lineWidth: 0, strokeStyle: '' };
}

describe('SvyCaptureAudio', () => {
    let service: SvyCaptureAudio;
    let ctx: ReturnType<typeof fakeContext2d>;
    let getUserMedia: ReturnType<typeof vi.fn>;
    let frames: Array<() => void>;
    const stream = { id: 'mic' };

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [SvyCaptureAudio, { provide: ServoyPublicService, useValue: {} }]
        });
        service = TestBed.inject(SvyCaptureAudio);

        ctx = fakeContext2d();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as any);
        getUserMedia = vi.fn(async () => stream);
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
        FakeAudioContext.created = 0;
        vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
        vi.stubGlobal('AudioContext', FakeAudioContext);
        frames = [];
        vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { frames.push(fn); return frames.length; });
    });

    afterEach(() => {
        document.getElementById('audioCanvasContainer')?.remove();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        delete (navigator as any).mediaDevices;
    });

    const flush = async () => {
        for (let i = 0; i < 3; i++) await Promise.resolve();
    };

    it('creates the recording overlay, asks for the microphone and starts recording', async () => {
        service.capture(vi.fn(), vi.fn());

        const container = document.getElementById('audioCanvasContainer') as HTMLDivElement;
        expect(container).not.toBeNull();
        expect(container.parentElement).toBe(document.body);
        expect(container.querySelector('span')!.textContent).toBe('RECORDING AUDIO');
        expect(container.querySelector('#audiocanvas')).toBeInstanceOf(HTMLCanvasElement);
        expect(getUserMedia).toHaveBeenCalledWith({ audio: true });

        await flush();
        expect(FakeMediaRecorder.last.stream).toBe(stream);
        expect(FakeMediaRecorder.last.start).toHaveBeenCalled();
        expect(container.style.visibility).toBe('visible');
    });

    it('draws the waveform from the analyser', async () => {
        service.capture(vi.fn(), vi.fn());
        await flush();

        expect(FakeAudioContext.created).toBe(1);
        expect(service.analyser.fftSize).toBe(2048);
        expect(ctx.fillRect).toHaveBeenCalled();
        expect(ctx.moveTo).toHaveBeenCalledTimes(1);
        // 3 samples after the first plus the closing line to the middle
        expect(ctx.lineTo).toHaveBeenCalledTimes(4);
        expect(ctx.stroke).toHaveBeenCalled();
        // draw() schedules itself for the next frame
        expect(frames.length).toBe(1);
        frames[0]();
        expect(ctx.stroke).toHaveBeenCalledTimes(2);
    });

    it('stop returns the recording as a base64 data url and removes the overlay', async () => {
        const onRecorded = vi.fn();
        service.capture(onRecorded, vi.fn());
        await flush();
        FakeMediaRecorder.last.ondataavailable!({ data: new Blob(['abc']) });

        const onStopped = vi.fn();
        service.stop(onStopped);

        expect(FakeMediaRecorder.last.stop).toHaveBeenCalled();
        expect(onStopped).toHaveBeenCalled();
        expect(document.getElementById('audioCanvasContainer')).toBeNull();
        await vi.waitFor(() => expect(onRecorded).toHaveBeenCalled());
        expect(onRecorded.mock.calls[0][0]).toMatch(/^data:audio\/ogg;\s*codecs=opus;base64,/);
        expect(service.chunks).toEqual([]);
    });

    it('stop without a callback still stops', async () => {
        service.capture(vi.fn(), vi.fn());
        await flush();
        expect(() => service.stop(null as any)).not.toThrow();
        expect(FakeMediaRecorder.last.stop).toHaveBeenCalled();
    });

    it('reuses an existing overlay', async () => {
        service.capture(vi.fn(), vi.fn());
        await flush();
        service.stop(null as any);
        const container = document.createElement('div');
        container.id = 'audioCanvasContainer';
        const canvas = document.createElement('canvas');
        canvas.id = 'audiocanvas';
        container.appendChild(canvas);
        document.body.appendChild(container);

        service.capture(vi.fn(), vi.fn());
        expect(service.cc).toBe(container);
        expect(service.ac).toBe(canvas);
        expect(document.querySelectorAll('#audioCanvasContainer').length).toBe(1);
    });

    it('calls the error callback when the microphone is not allowed', async () => {
        const error = new Error('NotAllowedError');
        getUserMedia.mockRejectedValueOnce(error);
        const onError = vi.fn();

        service.capture(vi.fn(), onError);
        await flush();
        expect(onError).toHaveBeenCalledWith(error);
    });

    it('logs when the browser has no getUserMedia', () => {
        delete (navigator as any).mediaDevices;
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        service.capture(vi.fn(), vi.fn());
        expect(log).toHaveBeenCalledWith('getUserMedia not supported on your browser!');
        expect(document.getElementById('audioCanvasContainer')).toBeNull();
    });
});
