import socket

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.bind(("0.0.0.0", 5005))

print("Waiting for Sensagram packets...")

while True:
    data, address = sock.recvfrom(65535)
    print("FROM:", address)
    print("DATA:", data.decode("utf-8", errors="replace"))
    print("----------------------")