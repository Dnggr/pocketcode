# PocketCode sample: NoSQL key-value store (Redis)
#
# 1. Start Redis in the terminal (leave it running in the background):
#      redis-server --daemonize yes
#    If it says the address is already in use, Redis is already running. That is fine.
# 2. Run this file:
#      python redis_basics.py      (on Linux/WSL2: python3 redis_basics.py)
# 3. When you are done:
#      redis-cli shutdown
#
# Expected output ends with: Cleaned up.

import redis

r = redis.Redis(host="127.0.0.1", port=6379, decode_responses=True)

try:
    r.ping()
except redis.exceptions.ConnectionError:
    raise SystemExit("Redis is not running. Start it with: redis-server --daemonize yes")

# Strings: one key, one value
r.set("practice:greeting", "hello")
print("greeting:", r.get("practice:greeting"))

# Counters
r.set("practice:visits", 0)
r.incr("practice:visits")
r.incr("practice:visits")
print("visits:", r.get("practice:visits"))

# Hashes: one key, many fields (like a small record)
r.hset("practice:user:1", mapping={"name": "Ana", "city": "Manila"})
print("user 1:", r.hgetall("practice:user:1"))

# Lists: ordered, push and pop
r.delete("practice:todo")
r.rpush("practice:todo", "learn redis", "learn sql")
print("todo:", r.lrange("practice:todo", 0, -1))

# Sets: unique values
r.sadd("practice:tags", "python", "nosql", "python")
print("tags:", sorted(r.smembers("practice:tags")))

# Expiry: the key deletes itself after 60 seconds
r.set("practice:session", "abc123", ex=60)
print("session expires in:", r.ttl("practice:session"), "seconds")

# Clean up everything this script created
for key in r.scan_iter("practice:*"):
    r.delete(key)
print("Cleaned up.")

# Try it yourself:
#   1. Store your own hash for "practice:user:2" and print one field with r.hget().
#   2. Use r.lpop() to take the first item off the todo list.
