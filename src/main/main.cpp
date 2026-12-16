/***************************************************************************
    Cannonball Main Entry Point.
    
    Copyright Chris White.
    See license.txt for more details.
***************************************************************************/

#include <cstring>
#include <iostream>

// SDL Library
#include <SDL.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

// SDL Specific Code
#include "sdl2/timer.hpp"
#include "sdl2/input.hpp"

#include "video.hpp"

#include "romloader.hpp"
#include "trackloader.hpp"
#include "stdint.hpp"
#include "main.hpp"
#include "engine/outrun.hpp"
#include "frontend/config.hpp"
#include "frontend/menu.hpp"

#include "engine/oinputs.hpp"
#include "engine/ooutputs.hpp"
#include "engine/omusic.hpp"

// Direct X Haptic Support.
// Fine to include on non-windows builds as dummy functions used.
#include "directx/ffeedback.hpp"

// ------------------------------------------------------------------------------------------------
// Initialize Shared Variables
// ------------------------------------------------------------------------------------------------
using namespace cannonball;

int    cannonball::state       = STATE_BOOT;
double cannonball::frame_ms    = 0;
int    cannonball::frame       = 0;
bool   cannonball::tick_frame  = true;
int    cannonball::fps_counter = 0;

// ------------------------------------------------------------------------------------------------
// Main Variables and Pointers
// ------------------------------------------------------------------------------------------------
Audio cannonball::audio;
Menu* menu;
bool pause_engine;


// ------------------------------------------------------------------------------------------------

static void quit_func(int code)
{
    audio.stop_audio();
    input.close_joy();
    forcefeedback::close();
    delete menu;
    SDL_Quit();
    exit(code);
}

static void process_events(void)
{
    SDL_Event event;

    // Grab all events from the queue.
    while(SDL_PollEvent(&event))
    {
        switch(event.type)
        {
            case SDL_KEYDOWN:
                // Handle key presses.
#ifndef __EMSCRIPTEN__
                if (event.key.keysym.sym == SDLK_ESCAPE)
                    state = STATE_QUIT;
                else
#endif
                if (false) {}
                else
                    input.handle_key_down(&event.key.keysym);
                break;

            case SDL_KEYUP:
                input.handle_key_up(&event.key.keysym);
                break;

            case SDL_JOYAXISMOTION:
                input.handle_joy_axis(&event.jaxis);
                break;

            case SDL_JOYBUTTONDOWN:
                input.handle_joy_down(&event.jbutton);
                break;

            case SDL_JOYBUTTONUP:
                input.handle_joy_up(&event.jbutton);
                break;

            case SDL_CONTROLLERAXISMOTION:
                input.handle_controller_axis(&event.caxis);
                break;

            case SDL_CONTROLLERBUTTONDOWN:
                input.handle_controller_down(&event.cbutton);
                break;

            case SDL_CONTROLLERBUTTONUP:
                input.handle_controller_up(&event.cbutton);
                break;

            case SDL_JOYHATMOTION:
                input.handle_joy_hat(&event.jhat);
                break;

            case SDL_JOYDEVICEADDED:
                input.open_joy();
                break;

            case SDL_JOYDEVICEREMOVED:
                input.close_joy();
                break;

            case SDL_QUIT:
                // Handle quit requests (like Ctrl-c).
                state = STATE_QUIT;
                break;
        }
    }
}

static void tick()
{
    frame++;

    // Non standard FPS: Determine whether to tick certain logic for the current frame.
    if (config.fps == 60)
        tick_frame = frame & 1;
    else if (config.fps == 120)
        tick_frame = (frame & 3) == 1;

    process_events();

    if (tick_frame)
    {
        oinputs.tick();           // Do Controls
        oinputs.do_gear();        // Digital Gear
    }
     
    switch (state)
    {
        case STATE_GAME:
        {
            if (tick_frame)
            {
                if (input.has_pressed(Input::TIMER)) outrun.freeze_timer = !outrun.freeze_timer;
                if (input.has_pressed(Input::PAUSE)) pause_engine = !pause_engine;
                if (input.has_pressed(Input::MENU))  state = STATE_INIT_MENU;
            }

            if (!pause_engine || input.has_pressed(Input::STEP))
            {
                outrun.tick(tick_frame);
                if (tick_frame) input.frame_done();
                osoundint.tick();
            }
            else
            {                
                if (tick_frame) input.frame_done();
            }
        }
        break;

        case STATE_INIT_GAME:
            if (config.engine.jap && !roms.load_japanese_roms())
            {
                state = STATE_QUIT;
            }
            else
            {
                tick_frame = true;
                pause_engine = false;
                outrun.init();
                state = STATE_GAME;
            }
            break;

        case STATE_MENU:
            menu->tick();
            input.frame_done();
            osoundint.tick();
            break;

        case STATE_INIT_MENU:
            oinputs.init();
            outrun.outputs->init();
            menu->init();
            state = STATE_MENU;
            break;
    }

    // Map OutRun outputs to CannonBall devices (SmartyPi Interface / Controller Rumble)
    outrun.outputs->writeDigitalToConsole();
    if (tick_frame)
    {
         input.set_rumble(outrun.outputs->is_set(OOutputs::D_MOTOR), config.controls.rumble);
    }
}

#ifdef __EMSCRIPTEN__
// ------------------------------------------------------------------------------------------------
// Browser main loop: driven by requestAnimationFrame. Runs as many engine frames as real time
// requires (capped), so the game keeps the correct speed on 60Hz and 120Hz displays.
// ------------------------------------------------------------------------------------------------
static double web_last = 0;
static double web_acc  = 0;

static void web_frame()
{
    double now = emscripten_get_now();
    if (web_last == 0) web_last = now - frame_ms;
    web_acc += now - web_last;
    web_last = now;

    // Avoid a spiral of death after the tab was hidden
    if (web_acc > frame_ms * 4) web_acc = frame_ms * 4;

    double step = frame_ms * audio.adjust_speed();
    bool ran = false;
    while (web_acc >= step)
    {
        web_acc -= step;
        tick();
        video.prepare_frame();
        audio.tick();
        ran = true;
    }
    if (ran)
        video.render_frame();

    if (state == STATE_QUIT)
    {
        emscripten_cancel_main_loop();
        quit_func(0);
    }
}

// ---- Control hooks for the web page ----
static int clampi(int v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : v); }

// steer: -1000 (full left) .. 1000 (full right). accel/brake: 0 .. 1000.
extern "C" EMSCRIPTEN_KEEPALIVE void cannonball_set_analog(int enabled, int steer, int accel, int brake)
{
    web_analog.enabled = enabled != 0;
    steer = clampi(steer, -1000, 1000);
    web_analog.steer = 0x80 + (steer * (0xB8 - 0x80)) / 1000; // engine steering range 0x48..0xB8
    web_analog.accel = (clampi(accel, 0, 1000) * 0xFF) / 1000;
    web_analog.brake = (clampi(brake, 0, 1000) * 0xFF) / 1000;
}

// button: an Input::presses value (e.g. 6 = gear, 8 = start, 14 = menu)
extern "C" EMSCRIPTEN_KEEPALIVE void cannonball_set_button(int button, int down)
{
    if (button >= 0 && button <= Input::MENU)
        input.keys[button] = down != 0;
}

// Set the gear directly (0 = low, 1 = high), e.g. from hand gestures. Ignored with automatic gears.
extern "C" EMSCRIPTEN_KEEPALIVE void cannonball_set_gear(int high)
{
    if (config.controls.gear != config.controls.GEAR_AUTO)
        oinputs.gear = high != 0;
}

extern "C" EMSCRIPTEN_KEEPALIVE int cannonball_get_gear()
{
    return oinputs.gear ? 1 : 0;
}

// Pause / resume the race (and its sound). Only applies during gameplay.
extern "C" EMSCRIPTEN_KEEPALIVE void cannonball_set_paused(int paused)
{
    bool p = paused != 0;
    if (state != STATE_GAME) p = false;
    if (p == pause_engine) return;
    pause_engine = p;
    if (p) audio.pause_audio(); else audio.resume_audio();
}

extern "C" EMSCRIPTEN_KEEPALIVE int cannonball_get_paused()
{
    return pause_engine ? 1 : 0;
}

extern "C" EMSCRIPTEN_KEEPALIVE int cannonball_get_state()
{
    return state;
}

extern "C" EMSCRIPTEN_KEEPALIVE void cannonball_pause_audio(int paused)
{
    if (paused) audio.pause_audio(); else audio.resume_audio();
}
#endif

static void main_loop()
{
#ifdef __EMSCRIPTEN__
    emscripten_set_main_loop(web_frame, 0, 1);
    return;
#endif

    // FPS Counter (If Enabled)
    Timer fps_count;
    int frame = 0;
    fps_count.start();

    // General Frame Timing
    bool vsync = config.video.vsync == 1 && video.supports_vsync();
    Timer frame_time;
    int t;                              // Actual timing of tick in ms as measured by SDL (ms)
    double deltatime  = 0;              // Time we want an entire frame to take (ms)
    int deltaintegral = 0;              // Integer version of above

    while (state != STATE_QUIT)
    {
        frame_time.start();
        // Tick Engine
        tick();

        // Draw SDL Video
        video.prepare_frame();
        video.render_frame();

        // Fill SDL Audio Buffer For Callback
        audio.tick();
        
        // Calculate Timings. Cap Frame Rate. Note this might be trumped by V-Sync
        if (!vsync)
        {
            deltatime += (frame_ms * audio.adjust_speed());
            deltaintegral = (int)deltatime;
            t = frame_time.get_ticks();
            
            if (t < deltatime)
                SDL_Delay((Uint32)(deltatime - t));

            deltatime -= deltaintegral;
        }

        if (config.video.fps_count)
        {
            frame++;
            // One second has elapsed
            if (fps_count.get_ticks() >= 1000)
            {
                fps_counter = frame;
                frame       = 0;
                fps_count.start();
            }
        }
    }

    quit_func(0);
}

// Very (very) simple command line parser.
// Returns true if everything is ok to proceed with launching th engine.
static bool parse_command_line(int argc, char* argv[])
{
    for (int i = 0; i < argc; i++)
    {
        if (strcmp(argv[i], "-cfgfile") == 0 && i+1 < argc)
        {
            config.set_config_file(argv[i+1]);
        }
        else if (strcmp(argv[i], "-file") == 0 && i+1 < argc)
        {
            if (!trackloader.set_layout_track(argv[i+1]))
                return false;
        }
        else if (strcmp(argv[i], "-help") == 0)
        {
            std::cout << "Command Line Options:\n\n" <<
                         "-cfgfile: Location and name of config.xml\n" <<
                         "-file   : LayOut Editor track data to load\n" << std::endl;
            return false;
        }
    }
    return true;
}

int main(int argc, char* argv[])
{
    // Parse command line arguments (config file location, LayOut data) 
    bool ok = parse_command_line(argc, argv);

    if (ok)
    {
        config.load(); // Load config.XML file
        ok = roms.load_revb_roms(config.sound.fix_samples);
    }
    if (!ok)
    {
        quit_func(1);
        return 0;
    }

    // Load gamecontrollerdb.txt mappings
    if (SDL_GameControllerAddMappingsFromFile((config.data.res_path + "gamecontrollerdb.txt").c_str()) == -1)
        std::cout << "Unable to load controller mapping" << std::endl;

    // Initialize timer and video systems
#ifdef __EMSCRIPTEN__
    // No haptic support in the browser build of SDL2
    if (SDL_Init(SDL_INIT_TIMER | SDL_INIT_VIDEO | SDL_INIT_JOYSTICK | SDL_INIT_GAMECONTROLLER) == -1)
#else
    if (SDL_Init(SDL_INIT_TIMER | SDL_INIT_VIDEO | SDL_INIT_JOYSTICK | SDL_INIT_GAMECONTROLLER | SDL_INIT_HAPTIC) == -1)
#endif
    {
        std::cerr << "SDL Initialization Failed: " << SDL_GetError() << std::endl;
        return 1;
    }

    // Load patched widescreen tilemaps
    if (!omusic.load_widescreen_map(config.data.res_path))
        std::cout << "Unable to load widescreen tilemaps" << std::endl;

    // Initialize SDL Video
    config.set_fps(config.video.fps);
    if (!video.init(&roms, &config.video))
        quit_func(1);

    // Initialize SDL Audio
    audio.init();

    state = config.menu.enabled ? STATE_INIT_MENU : STATE_INIT_GAME;

    // Initalize SDL Controls
    input.init(config.controls.pad_id,
               config.controls.keyconfig, config.controls.padconfig, 
               config.controls.analog,    config.controls.axis, config.controls.invert, config.controls.asettings);

    if (config.controls.haptic) 
        config.controls.haptic = forcefeedback::init(config.controls.max_force, config.controls.min_force, config.controls.force_duration);
        
    // Populate menus
    menu = new Menu();
    menu->populate();
    main_loop();  // Loop until we quit the app

    // Never Reached
    return 0;
}
