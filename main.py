#!/usr/bin/env python3
"""Sub Studio - run this file, a browser window opens with the UI.

Usage:  python main.py [port]
Needs:  Python 3.8+ (standard library only) and ffmpeg in PATH for audio cutting.
"""
import sys
import threading
import webbrowser

import dialogs
from server import create_server


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    httpd = create_server(port)
    url = f"http://127.0.0.1:{httpd.server_address[1]}/"
    print(f"Sub Studio running at {url}   (Ctrl+C to quit)")
    threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    dialogs.warm()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nBye!")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
