# PocketCode sample: NoSQL document store (TinyDB)
#
# No server needed. TinyDB keeps documents in a JSON file next to this script.
# Run it: tap ▶ at the top of the screen.
# (If it says "No module named 'tinydb'": settings ⚙ -> Python packages -> install tinydb.)
#
# Afterwards open practice_db.json in the files list to see how the documents are stored.

from pathlib import Path

from tinydb import Query, TinyDB

db = TinyDB(Path(__file__).with_name("practice_db.json"))
students = db.table("students")
students.truncate()  # start clean on every run

# Insert documents. They do not need the same fields.
students.insert({"name": "Ana", "city": "Manila", "grades": {"python": 92, "sql": 85}})
students.insert({"name": "Ben", "city": "Cebu", "grades": {"python": 78}})
students.insert({"name": "Cara", "city": "Manila", "grades": {"sql": 95}, "tags": ["scholar"]})
print("count:", len(students))

Student = Query()

# Find by a field
print("in Manila:", [s["name"] for s in students.search(Student.city == "Manila")])

# Find by a nested field
print("python >= 80:", [s["name"] for s in students.search(Student.grades.python >= 80)])

# Find documents that have a field at all
print("has tags:", [s["name"] for s in students.search(Student.tags.exists())])

# Update
students.update({"city": "Davao"}, Student.name == "Ben")
print("Ben now:", students.get(Student.name == "Ben"))

# Delete
students.remove(Student.name == "Cara")
print("after delete:", [s["name"] for s in students.all()])

db.close()

# Try it yourself:
#   1. Insert yourself as a student and search for your city.
#   2. Find everyone whose sql grade is above 80.
