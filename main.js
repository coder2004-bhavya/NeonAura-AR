/** 
 * GLOBALS & CONFIG
 */
const videoElement = document.querySelector('.input_video');
const bgCanvas = document.getElementById('bgCanvas');
const mainCanvas = document.getElementById('mainCanvas');
const bgCtx = bgCanvas.getContext('2d');
const ctx = mainCanvas.getContext('2d');

let width = window.innerWidth;
let height = window.innerHeight;

let time = 0;
let lastTime = performance.now();
let framesThisSecond = 0;
let lastFpsTime = performance.now();

let currentHands = []; // Latest data from MediaPipe
let handVelocities = 0; // Average hand movement speed
let handSpreadHistory = []; // For spell casting

// Theme Config
let currentTheme = 'Rainbow';
const themes = {
    'Rainbow':   (t, index, total) => `hsl(${(t * 100 + index * (360/total)) % 360}, 100%, 60%)`,
    'Cyberpunk': (t, index, total) => (index % 2 === 0) ? '#ff003c' : '#00f0ff',
    'Lava':      (t, index, total) => `hsl(${(10 + (index * 10)) % 40}, 100%, ${50 + Math.sin(t)*10}%)`,
    'Ocean':     (t, index, total) => `hsl(${180 + (index * 20)}, 100%, 60%)`,
    'Galaxy':    (t, index, total) => `hsl(${260 + Math.sin(t*2 + index)*40}, 100%, 65%)`
};

// Advanced Physics & AR Engines Data
let particles = [];
let ripples = [];
let drawingPaths = []; // Air Drawing
let holograms = []; // Interactable Physics Objects
const FINGER_TIPS = [4, 8, 12, 16, 20];

// Matrix Background
let matrixColumns = [];
const fontSize = 16;
let maxColumns = 0;

// Audio Node References
let audioCtx = null;
let humOsc = null;
let humGain = null;

// UI Elements
const uiHands = document.getElementById('ui-hands');
const uiFps = document.getElementById('ui-fps');
const uiGesture = document.getElementById('ui-gesture');
const uiSpread = document.getElementById('ui-spread');

// Mid-Air UI Buttons
let uiButtons = [
    { id: 'Rainbow', x: 0, y: 0, radius: 40, progress: 0 },
    { id: 'Cyberpunk', x: 0, y: 0, radius: 40, progress: 0 },
    { id: 'Lava', x: 0, y: 0, radius: 40, progress: 0 },
    { id: 'Ocean', x: 0, y: 0, radius: 40, progress: 0 },
    { id: 'Galaxy', x: 0, y: 0, radius: 40, progress: 0 }
];

/**
 * INITIALIZATION
 */
function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    bgCanvas.width = width;
    bgCanvas.height = height;
    mainCanvas.width = width;
    mainCanvas.height = height;
    
    maxColumns = Math.floor(width / fontSize);
    matrixColumns = new Array(maxColumns).fill(1).map(() => Math.random() * height/fontSize);
    
    // Position Mid-Air UI Buttons at the bottom
    const totalWidth = (uiButtons.length - 1) * 100;
    const startX = width / 2 - totalWidth / 2;
    uiButtons.forEach((btn, i) => {
        btn.x = startX + (i * 100);
        btn.y = height - 80;
    });
}
window.addEventListener('resize', resize);
resize();

// Start button triggers AudioContext and hides overlay
document.getElementById('startBtn').addEventListener('click', () => {
    document.getElementById('startOverlay').classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');
    initAudio();
    initMediaPipe();
    spawnHolograms(5); // Spawn initial physics objects
    requestAnimationFrame(renderLoop);
});


/**
 * AUDIO ENGINE (AR Theremin)
 */
function initAudio() {
    try {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        
        humOsc = audioCtx.createOscillator();
        humGain = audioCtx.createGain();
        
        humOsc.type = 'sine';
        humOsc.frequency.value = 100;
        humGain.gain.value = 0; // Mute until hands are seen
        
        humOsc.connect(humGain);
        humGain.connect(audioCtx.destination);
        humOsc.start();
    } catch(e) {
        console.error("Web Audio API failed", e);
    }
}

function triggerZap() {
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(800, audioCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(40, audioCtx.currentTime + 0.1);
    
    gainNode.gain.setValueAtTime(0.5, audioCtx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.1);
    
    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    
    osc.start();
    osc.stop(audioCtx.currentTime + 0.15);
}

function updateHum(activeHands) {
    if (!audioCtx || !humGain) return;
    
    if (activeHands.length === 0) {
        humGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.1);
        return;
    }

    // AR Theremin Logic
    // Hand 0 (usually right hand if mirrored) controls Volume via X axis
    // Hand 1 (usually left hand if mirrored) controls Pitch via Y axis
    let pitchHand = activeHands.length > 1 ? activeHands[1] : activeHands[0];
    let volHand = activeHands[0];
    
    // Y axis of index finger controls pitch (higher up = higher pitch)
    const yNorm = 1.0 - Math.min(Math.max(pitchHand[8].y, 0), 1);
    const targetFreq = 100 + (yNorm * 800); // 100Hz to 900Hz
    
    // X axis of index finger controls volume
    const xNorm = Math.min(Math.max(volHand[8].x, 0), 1);
    const targetVolume = 0.01 + (xNorm * 0.15);
    
    humOsc.frequency.setTargetAtTime(targetFreq, audioCtx.currentTime, 0.1);
    humGain.gain.setTargetAtTime(targetVolume, audioCtx.currentTime, 0.1);
}

/**
 * MATH & STATE LOGIC
 */
function getDist(p1, p2) {
    return Math.hypot(p1.x - p2.x, p1.y - p2.y);
}

// Convert normalized landmark to specific canvas scale
function mapToCanvas(point) {
    return { x: point.x * width, y: point.y * height };
}

let lastPinchState = [false, false];
let isDrawing = [false, false];
let lastCameraGestureTime = 0;

function detectGestures() {
    if (!currentHands.length) return;
    
    let currentSpread = 0;
    
    currentHands.forEach((hand, idx) => {
        const thumb = hand[4];
        const index = hand[8];
        const dist = getDist(thumb, index);
        const isPinching = dist < 0.05;
        
        // 1. Air Drawing & Pinch Detection
        if (isPinching) {
            const pt = mapToCanvas({ x: (thumb.x + index.x)/2, y: (thumb.y + index.y)/2 });
            if (!lastPinchState[idx]) {
                // Just started pinching
                triggerZap();
                createShockwave(pt, themes[currentTheme](time, 1, 1));
                drawingPaths.push({
                    color: themes[currentTheme](time, Math.random()*10, 10),
                    points: [pt]
                });
                isDrawing[idx] = true;
            } else if (isDrawing[idx] && drawingPaths.length > 0) {
                // Continue drawing
                drawingPaths[drawingPaths.length - 1].points.push(pt);
            }
        } else {
            isDrawing[idx] = false;
        }
        lastPinchState[idx] = isPinching;
        
        // Calculate Spread for Spells
        if (idx === 0) {
            const spread = getDist(hand[0], hand[12]); // Palm to middle finger
            currentSpread = Math.min(Math.round(spread * 300), 100);
            uiSpread.innerText = currentSpread + '%';
        }

        // 2. Mid-Air UI Interaction
        const indexPt = mapToCanvas(index);
        uiButtons.forEach(btn => {
            if (getDist(indexPt, btn) < btn.radius * 1.5) {
                btn.progress += 0.05; // Fill up over time
                if (btn.progress >= 1) {
                    currentTheme = btn.id;
                    document.documentElement.style.setProperty('--accent', themes[currentTheme](0, 1, 1));
                    btn.progress = 0; // Reset
                    createShockwave(btn, themes[currentTheme](0,1,1));
                    triggerZap();
                }
            } else {
                btn.progress = Math.max(0, btn.progress - 0.1); // Decay
            }
        });
    });

    // 3. Magic Spells (Burst Detection)
    handSpreadHistory.push(currentSpread);
    if (handSpreadHistory.length > 10) handSpreadHistory.shift();
    
    // If spread went from < 30 (fist) to > 80 (open) very quickly
    if (handSpreadHistory[0] < 30 && currentSpread > 80) {
        // CAST SPELL!
        const palmPt = mapToCanvas(currentHands[0][0]);
        createShockwave(palmPt, themes[currentTheme](time, 1, 1));
        createParticles(palmPt, themes[currentTheme](time, 1, 1), 50); // Massive burst
        triggerZap();
        handSpreadHistory = []; // Reset to prevent multiple casts
        uiGesture.innerText = "SPELL CAST!";
    } else {
        uiGesture.innerText = currentSpread > 50 ? "Open Hand" : "Fist";
    }

    // 4. Camera Snapshot Gesture (Form a rectangle with thumbs and index fingers of both hands)
    if (currentHands.length === 2 && performance.now() - lastCameraGestureTime > 3000) {
        const h1 = currentHands[0];
        const h2 = currentHands[1];
        // Check if index fingers are horizontal and thumbs are vertical (approx rectangle)
        const iDist = getDist(h1[8], h2[8]); // Distance between index tips
        const tDist = getDist(h1[4], h2[4]); // Distance between thumb tips
        
        // If index tips and thumb tips are relatively close, and spread is open
        if (iDist < 0.2 && tDist < 0.2 && currentSpread > 40 && !lastPinchState[0] && !lastPinchState[1]) {
            lastCameraGestureTime = performance.now();
            takeSnapshot();
        }
    }
    
    // 5. Canvas Wipe Gesture (Both hands open, moving fast)
    if (currentHands.length === 2 && currentSpread > 80 && handVelocities > 0.5) {
        drawingPaths = []; // Erase
    }
}

function takeSnapshot() {
    // Flash effect
    const overlay = document.getElementById('flashOverlay');
    overlay.classList.add('flash');
    setTimeout(() => overlay.classList.remove('flash'), 100);
    
    // Play sound
    if (audioCtx) {
        const osc = audioCtx.createOscillator();
        osc.type = 'square';
        osc.frequency.setValueAtTime(1000, audioCtx.currentTime);
        osc.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.1);
    }

    // Combine video, bgCanvas, and mainCanvas into one image
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = width;
    tempCanvas.height = height;
    const tempCtx = tempCanvas.getContext('2d');
    
    // Draw mirrored video
    tempCtx.translate(width, 0);
    tempCtx.scale(-1, 1);
    tempCtx.drawImage(videoElement, 0, 0, width, height);
    tempCtx.setTransform(1, 0, 0, 1, 0, 0); // Reset transform
    
    // Draw AR layers
    tempCtx.drawImage(bgCanvas, 0, 0);
    tempCtx.drawImage(mainCanvas, 0, 0);
    
    // Download
    const link = document.createElement('a');
    link.download = `NeonAura_AR_${Date.now()}.png`;
    link.href = tempCanvas.toDataURL('image/png');
    link.click();
}

/**
 * EFFECTS & PHYSICS
 */
function createParticles(pos, color, count = 3) {
    for (let i=0; i<count; i++) {
        particles.push({
            x: pos.x,
            y: pos.y,
            vx: (Math.random() - 0.5) * 15,
            vy: (Math.random() - 0.5) * 15,
            life: 1.0,
            color: color,
            size: Math.random() * 4 + 2
        });
    }
}

function createShockwave(pos, color) {
    ripples.push({
        x: pos.x,
        y: pos.y,
        radius: 0,
        maxRadius: 150 + Math.random() * 100,
        life: 1.0,
        color: color
    });
}

function spawnHolograms(count) {
    for (let i=0; i<count; i++) {
        holograms.push({
            x: Math.random() * width,
            y: Math.random() * height * 0.5,
            vx: (Math.random() - 0.5) * 5,
            vy: (Math.random() - 0.5) * 5,
            radius: 20 + Math.random() * 20,
            color: themes['Cyberpunk'](0, i, count) // Initial colors
        });
    }
}

function drawBackground() {
    bgCtx.globalCompositeOperation = 'destination-out';
    bgCtx.fillStyle = `rgba(0, 0, 0, ${0.15 + Math.min(handVelocities*10, 0.5)})`;
    bgCtx.fillRect(0, 0, width, height);
    bgCtx.globalCompositeOperation = 'source-over';

    bgCtx.fillStyle = themes[currentTheme](time, 1, 1);
    bgCtx.font = fontSize + "px monospace";
    
    let speedMult = 1 + (handVelocities * 100);

    for (let i = 0; i < matrixColumns.length; i++) {
        if (Math.random() > 0.95) {
            const char = String.fromCharCode(0x30A0 + Math.random() * 96);
            bgCtx.fillText(char, i * fontSize, matrixColumns[i] * fontSize);
        }
        
        matrixColumns[i] += Math.random() * speedMult;
        
        if (matrixColumns[i] * fontSize > height && Math.random() > 0.9) {
            matrixColumns[i] = 0;
        }
    }
}

function updatePhysics() {
    // 1. Hologram Interactions
    holograms.forEach(holo => {
        holo.x += holo.vx;
        holo.y += holo.vy;
        holo.vy += 0.05; // Light gravity
        
        // Edge bouncing
        if (holo.x - holo.radius < 0 || holo.x + holo.radius > width) holo.vx *= -0.9;
        if (holo.y - holo.radius < 0 || holo.y + holo.radius > height) holo.vy *= -0.9;
        
        // Keep in bounds
        holo.x = Math.max(holo.radius, Math.min(width - holo.radius, holo.x));
        holo.y = Math.max(holo.radius, Math.min(height - holo.radius, holo.y));

        // Hand Collisions
        currentHands.forEach(hand => {
            FINGER_TIPS.forEach(tipIdx => {
                const pt = mapToCanvas(hand[tipIdx]);
                const dist = getDist(pt, holo);
                if (dist < holo.radius + 15) { // Collision
                    // Bat the ball away
                    const angle = Math.atan2(holo.y - pt.y, holo.x - pt.x);
                    const force = 5 + handVelocities * 100;
                    holo.vx += Math.cos(angle) * force;
                    holo.vy += Math.sin(angle) * force;
                    
                    // Cap velocity
                    holo.vx = Math.max(-15, Math.min(15, holo.vx));
                    holo.vy = Math.max(-15, Math.min(15, holo.vy));
                    
                    createParticles(holo, holo.color, 1);
                }
            });
        });

        // Draw Hologram
        holo.color = themes[currentTheme](time, Math.abs(holo.vx), 15); // Dynamic color
        ctx.beginPath();
        ctx.arc(holo.x, holo.y, holo.radius, 0, Math.PI * 2);
        ctx.fillStyle = holo.color;
        ctx.shadowBlur = 20;
        ctx.shadowColor = holo.color;
        ctx.fill();
        // Inner core
        ctx.beginPath();
        ctx.arc(holo.x, holo.y, holo.radius * 0.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.shadowBlur = 0;
    });

    // 2. Particles
    for (let i = particles.length - 1; i >= 0; i--) {
        let p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.life -= 0.02;     
        p.vy += 0.2;        
        
        if (p.life <= 0) {
            particles.splice(i, 1);
        } else {
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
            ctx.fillStyle = p.color;
            ctx.globalAlpha = p.life;
            ctx.fill();
        }
    }
    
    // 3. Ripples
    for (let i = ripples.length - 1; i >= 0; i--) {
        let r = ripples[i];
        r.radius += (r.maxRadius - r.radius) * 0.1;
        r.life -= 0.03;
        
        if (r.life <= 0) {
            ripples.splice(i, 1);
        } else {
            ctx.beginPath();
            ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
            ctx.strokeStyle = r.color;
            ctx.lineWidth = 4 * r.life;
            ctx.globalAlpha = r.life;
            ctx.stroke();
        }
    }
    ctx.globalAlpha = 1.0; 
}

function drawMidAirUI() {
    uiButtons.forEach(btn => {
        ctx.beginPath();
        ctx.arc(btn.x, btn.y, btn.radius, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Label
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.font = '12px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(btn.id, btn.x, btn.y + btn.radius + 20);

        // Progress ring
        if (btn.progress > 0) {
            ctx.beginPath();
            ctx.arc(btn.x, btn.y, btn.radius, -Math.PI/2, (-Math.PI/2) + (Math.PI * 2 * btn.progress));
            ctx.strokeStyle = themes[currentTheme](time, 1, 1);
            ctx.lineWidth = 4;
            ctx.stroke();
        }

        // Active State Glow
        if (currentTheme === btn.id) {
            ctx.beginPath();
            ctx.arc(btn.x, btn.y, btn.radius - 10, 0, Math.PI * 2);
            ctx.fillStyle = themes[currentTheme](time, 1, 1);
            ctx.shadowBlur = 15;
            ctx.shadowColor = themes[currentTheme](time, 1, 1);
            ctx.fill();
            ctx.shadowBlur = 0;
        }
    });
}

function drawAirPaths() {
    drawingPaths.forEach(path => {
        if (path.points.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(path.points[0].x, path.points[0].y);
        for (let i = 1; i < path.points.length; i++) {
            ctx.lineTo(path.points[i].x, path.points[i].y);
        }
        ctx.strokeStyle = path.color;
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.shadowBlur = 10;
        ctx.shadowColor = path.color;
        ctx.stroke();
        ctx.shadowBlur = 0;
    });
}

/**
 * MAIN RENDER PIPELINE
 */
function renderLoop(timestamp) {
    requestAnimationFrame(renderLoop);
    
    let dt = (timestamp - lastTime) / 1000;
    lastTime = timestamp;
    time += dt;

    framesThisSecond++;
    if (timestamp > lastFpsTime + 1000) {
        uiFps.innerText = framesThisSecond;
        framesThisSecond = 0;
        lastFpsTime = timestamp;
    }

    drawBackground();

    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
    ctx.fillRect(0, 0, width, height);

    ctx.globalCompositeOperation = 'screen'; 

    updatePhysics();
    drawAirPaths();
    drawMidAirUI();

    if (currentHands.length > 0) {
        
        currentHands.forEach((hand, handIndex) => {
            const glowColor = themes[currentTheme](time, handIndex, 2);
            
            if (typeof drawConnectors !== 'undefined') {
                drawConnectors(ctx, hand, HAND_CONNECTIONS, {
                    color: glowColor,
                    lineWidth: 2
                });
            }
            
            ctx.shadowBlur = 15;
            ctx.shadowColor = glowColor;
            
            FINGER_TIPS.forEach((tipIndex, idx) => {
                const pt = mapToCanvas(hand[tipIndex]);
                const tipCol = themes[currentTheme](time, idx, FINGER_TIPS.length);
                
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
                ctx.fillStyle = '#fff';
                ctx.fill();

                if (Math.random() > 0.6) {
                    createParticles(pt, tipCol, 1);
                }
            });
            ctx.shadowBlur = 0; 
        });

        if (currentHands.length >= 2) {
            const h1 = currentHands[0];
            const h2 = currentHands[1];

            FINGER_TIPS.forEach((tipIndex, idx) => {
                const pt1 = mapToCanvas(h1[tipIndex]);
                const pt2 = mapToCanvas(h2[tipIndex]);
                const dist = getDist(pt1, pt2);
                
                const col = themes[currentTheme](time, idx, FINGER_TIPS.length);
                
                if (dist < 150 && Math.random() > 0.5) {
                    ctx.beginPath();
                    ctx.moveTo(pt1.x, pt1.y);
                    const midX = (pt1.x + pt2.x)/2 + (Math.random() - 0.5) * 50;
                    const midY = (pt1.y + pt2.y)/2 + (Math.random() - 0.5) * 50;
                    ctx.lineTo(midX, midY);
                    ctx.lineTo(pt2.x, pt2.y);
                    
                    ctx.strokeStyle = '#ffffff';
                    ctx.shadowBlur = 20;
                    ctx.shadowColor = col;
                    ctx.lineWidth = 3;
                    ctx.stroke();
                }

                ctx.beginPath();
                ctx.moveTo(pt1.x, pt1.y);
                ctx.lineTo(pt2.x, pt2.y);
                
                let grad = ctx.createLinearGradient(pt1.x, pt1.y, pt2.x, pt2.y);
                grad.addColorStop(0, themes[currentTheme](time, idx, 5));
                grad.addColorStop(0.5, themes[currentTheme](time, idx + 1, 5));
                grad.addColorStop(1, themes[currentTheme](time, idx + 2, 5));
                
                ctx.strokeStyle = grad;
                ctx.lineWidth = 4;
                ctx.shadowBlur = 10;
                ctx.shadowColor = col;
                ctx.stroke();
                ctx.shadowBlur = 0;
            });
        }
        
        detectGestures();
    }
    
    ctx.globalCompositeOperation = 'source-over'; 
}

/**
 * MEDIAPIPE INITIALIZATION
 */
function initMediaPipe() {
    const hands = new Hands({locateFile: (file) => {
        return `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`;
    }});

    hands.setOptions({
        maxNumHands: 2,
        modelComplexity: 1, 
        minDetectionConfidence: 0.7,
        minTrackingConfidence: 0.7
    });

    hands.onResults((results) => {
        if (!audioCtx) return; 

        uiHands.innerText = results.multiHandLandmarks ? results.multiHandLandmarks.length : 0;
        
        if (currentHands.length > 0 && results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
            let vSum = 0;
            const oldP = currentHands[0][8];
            const newP = results.multiHandLandmarks[0][8];
            if (oldP && newP) {
                vSum += getDist(oldP, newP);
                handVelocities = vSum; 
            }
        } else {
            handVelocities = 0;
        }

        currentHands = results.multiHandLandmarks || [];
        updateHum(currentHands);
    });

    const camera = new Camera(videoElement, {
        onFrame: async () => {
            await hands.send({image: videoElement});
        },
        width: 1280,
        height: 720,
        facingMode: 'user'
    });
    
    camera.start();
}
