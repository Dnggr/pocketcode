# PocketCode sample: Python
#
# Run it, either way:
#   - key row: page 3, tap the Run button (▶)
#   - terminal: python hello.py      (on Linux/WSL2: python3 hello.py)
#
# Expected output:
#   Hi Ana
#   Hi Ben
#   Total: 15
#   Evens: [2, 4]


def greet(name):
    return f"Hi {name}"


for n in ["Ana", "Ben"]:
    print(greet(n))

numbers = [1, 2, 3, 4, 5]
print("Total:", sum(numbers))
print("Evens:", [n for n in numbers if n % 2 == 0])

# Try it yourself:
#   1. Add your own name to the list above and run again.
#   2. Write a function square(n) and print the squares of `numbers`.
