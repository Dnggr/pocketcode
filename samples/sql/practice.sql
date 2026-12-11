-- PocketCode sample: SQL
--
-- Run with SQLite (no setup). In the terminal, from this folder:
--   sqlite3 -header -column practice.db < practice.sql
--
-- Run it as many times as you like: it rebuilds the tables each time.
-- To explore afterwards:  sqlite3 practice.db   then type queries, .tables, .quit
--
-- The same file also runs on PostgreSQL:
--   psql -d YOUR_DATABASE -f practice.sql
-- (see docs/troubleshooting.md, "PostgreSQL", for starting a server)

DROP TABLE IF EXISTS enrollments;
DROP TABLE IF EXISTS students;

CREATE TABLE students (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL
);

CREATE TABLE enrollments (
  student_id INTEGER NOT NULL REFERENCES students (id),
  course TEXT NOT NULL,
  grade INTEGER NOT NULL
);

INSERT INTO students (id, name, city) VALUES
  (1, 'Ana', 'Manila'),
  (2, 'Ben', 'Cebu'),
  (3, 'Cara', 'Manila');

INSERT INTO enrollments (student_id, course, grade) VALUES
  (1, 'Python', 92),
  (1, 'SQL', 85),
  (2, 'Python', 78),
  (3, 'SQL', 95);

-- 1. Everything in a table
SELECT * FROM students;

-- 2. Filter and sort
SELECT name, city FROM students WHERE city = 'Manila' ORDER BY name;

-- 3. Join two tables
SELECT s.name, e.course, e.grade
FROM students s
JOIN enrollments e ON e.student_id = s.id
ORDER BY e.grade DESC;

-- 4. Group and aggregate
SELECT course, COUNT(*) AS students, AVG(grade) AS average_grade
FROM enrollments
GROUP BY course
ORDER BY course;

-- 5. Change data
UPDATE enrollments SET grade = 80 WHERE student_id = 2 AND course = 'Python';
SELECT s.name, e.grade FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.id = 2;

-- Try it yourself:
--   1. Insert a new student and enroll them in a course.
--   2. List students who have no enrollments (hint: LEFT JOIN ... WHERE e.student_id IS NULL).
