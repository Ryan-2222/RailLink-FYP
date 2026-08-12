"""Data that belongs to the signed-in user and is not a booking.

The web client keeps a copy of each list on the device so the home screen
opens with no connection. These endpoints are the source of truth.
"""

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user
from app.models import Favourite, SavedPassenger, SearchHistory, Station, User, UserPreference
from app.schemas import (
    FavouriteIn,
    FavouriteOut,
    PreferenceIn,
    PreferenceOut,
    SavedPassengerIn,
    SavedPassengerOut,
    SearchHistoryIn,
    SearchHistoryOut,
)

router = APIRouter(prefix="/me", tags=["me"])

HISTORY_LIMIT = 6


def _known_station(db: Session, text: str) -> Station:
    station = (
        db.query(Station)
        .filter((Station.code == text.strip()) | (Station.name == text.strip()))
        .first()
    )
    if station is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unknown station: {text}")
    return station


@router.get("/passengers", response_model=list[SavedPassengerOut])
def list_passengers(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> list[SavedPassenger]:
    return db.query(SavedPassenger).filter(SavedPassenger.user_id == user.id).order_by(SavedPassenger.id).all()


@router.post("/passengers", response_model=SavedPassengerOut, status_code=status.HTTP_201_CREATED)
def add_passenger(
    body: SavedPassengerIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SavedPassenger:
    name = body.name.strip()
    existing = (
        db.query(SavedPassenger)
        .filter(SavedPassenger.user_id == user.id, func.lower(SavedPassenger.name) == name.lower())
        .first()
    )
    if existing is not None:
        return existing
    passenger = SavedPassenger(user_id=user.id, name=name)
    db.add(passenger)
    db.commit()
    db.refresh(passenger)
    return passenger


@router.delete("/passengers/{passenger_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_passenger(
    passenger_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> None:
    passenger = db.get(SavedPassenger, passenger_id)
    if passenger is None or passenger.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Saved passenger not found")
    db.delete(passenger)
    db.commit()


@router.get("/favourites", response_model=list[FavouriteOut])
def list_favourites(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> list[Favourite]:
    return (
        db.query(Favourite)
        .filter(Favourite.user_id == user.id)
        .order_by(Favourite.created_at.desc(), Favourite.id.desc())
        .all()
    )


@router.put("/favourites", response_model=FavouriteOut)
def save_favourite(
    body: FavouriteIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Favourite:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    code = body.train_code.strip().upper()
    existing = (
        db.query(Favourite)
        .filter(
            Favourite.user_id == user.id,
            Favourite.train_code == code,
            Favourite.origin == origin,
            Favourite.destination == destination,
        )
        .first()
    )
    if existing is not None:
        return existing
    favourite = Favourite(user_id=user.id, train_code=code, origin=origin, destination=destination)
    db.add(favourite)
    db.commit()
    db.refresh(favourite)
    return favourite


@router.delete("/favourites", status_code=status.HTTP_204_NO_CONTENT)
def remove_favourite(
    body: FavouriteIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> None:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    favourite = (
        db.query(Favourite)
        .filter(
            Favourite.user_id == user.id,
            Favourite.train_code == body.train_code.strip().upper(),
            Favourite.origin == origin,
            Favourite.destination == destination,
        )
        .first()
    )
    if favourite is not None:
        db.delete(favourite)
        db.commit()


@router.get("/search-history", response_model=list[SearchHistoryOut])
def list_history(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> list[SearchHistoryOut]:
    rows = (
        db.query(SearchHistory)
        .filter(SearchHistory.user_id == user.id)
        .order_by(SearchHistory.searched_at.desc(), SearchHistory.id.desc())
        .limit(HISTORY_LIMIT)
        .all()
    )
    return [
        SearchHistoryOut(origin=row.origin, destination=row.destination, date=row.travel_date, at=row.searched_at)
        for row in rows
    ]


@router.post("/search-history", response_model=list[SearchHistoryOut], status_code=status.HTTP_201_CREATED)
def add_history(
    body: SearchHistoryIn,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[SearchHistoryOut]:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    # Searching the same pair again moves it to the top instead of adding a row.
    same = (
        db.query(SearchHistory)
        .filter(
            SearchHistory.user_id == user.id,
            SearchHistory.origin == origin,
            SearchHistory.destination == destination,
        )
        .all()
    )
    for row in same:
        db.delete(row)
    db.add(SearchHistory(user_id=user.id, origin=origin, destination=destination, travel_date=body.date))
    db.commit()
    response.status_code = status.HTTP_200_OK if same else status.HTTP_201_CREATED
    return list_history(db, user)


@router.delete("/search-history", status_code=status.HTTP_204_NO_CONTENT)
def clear_history(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    db.query(SearchHistory).filter(SearchHistory.user_id == user.id).delete()
    db.commit()


@router.get("/preferences", response_model=PreferenceOut | None)
def get_preferences(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> UserPreference | None:
    return db.get(UserPreference, user.id)


@router.put("/preferences", response_model=PreferenceOut)
def save_preferences(
    body: PreferenceIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> UserPreference:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    prefs = db.get(UserPreference, user.id)
    if prefs is None:
        prefs = UserPreference(user_id=user.id, origin=origin, destination=destination)
        db.add(prefs)
    else:
        prefs.origin = origin
        prefs.destination = destination
    db.commit()
    db.refresh(prefs)
    return prefs
