.PHONY: up down migrate seed test

up:
	docker compose up -d --build

down:
	docker compose down

migrate:
	docker compose exec backend alembic upgrade head

seed:
	docker compose exec backend python /scripts/seed.py

test:
	docker compose exec backend pytest -q
